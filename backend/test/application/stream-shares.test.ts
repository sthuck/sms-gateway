import { describe, expect, it } from "vitest";
import {
  InviteStreamShare,
  ListStreamShares,
  RevokeStreamShare,
} from "../../src/application/use-cases/index.js";
import type { RateLimitDecision } from "../../src/domain/device/types.js";
import { ShareError } from "../../src/domain/share/index.js";
import type { AuditRepository } from "../../src/ports/outbound/audit-repository.js";
import type { ShareInviteRateLimiter } from "../../src/ports/outbound/share-invite-rate-limiter.js";
import { MemoryShareRepository, MemoryUserRepository } from "./fakes/memory-ports.js";

const OWNER = "00000000-0000-4000-8000-0000000000aa";
const GRANTEE = "00000000-0000-4000-8000-0000000000bb";
const STREAM = "00000000-0000-4000-8000-0000000000cc";

class MemoryAudit implements AuditRepository {
  readonly rows: Array<{ action: string; streamId?: string | null }> = [];
  async append(input: {
    ownerId: string;
    actorType: string;
    actorId: string;
    action: string;
    streamId?: string | null;
  }): Promise<void> {
    this.rows.push({ action: input.action, streamId: input.streamId ?? null });
  }
}

class MemoryInviteLimiter implements ShareInviteRateLimiter {
  allowed = true;
  calls = 0;
  async checkInviteAllowed(_ownerId: string): Promise<RateLimitDecision> {
    this.calls += 1;
    if (!this.allowed) {
      return { allowed: false, limit: 20, remaining: 0, resetSec: 60, retryAfterSec: 60 };
    }
    return { allowed: true, limit: 20, remaining: 19, resetSec: 3600, retryAfterSec: 0 };
  }
}

function stack() {
  const shares = new MemoryShareRepository();
  shares.seedStreamMeta(STREAM, {
    name: "Banks",
    ownerDisplayName: "Alice",
    ownerEmail: "alice@example.com",
  });
  const users = new MemoryUserRepository();
  void users.create({
    ownerId: OWNER,
    email: "alice@example.com",
    mfaEnrolled: true,
    lastAuthMethod: "pwd",
    displayName: "Alice",
  });
  void users.create({
    ownerId: GRANTEE,
    email: "kid@example.com",
    mfaEnrolled: true,
    lastAuthMethod: "pwd",
    displayName: "Kid",
  });
  const audit = new MemoryAudit();
  const rateLimiter = new MemoryInviteLimiter();
  return {
    shares,
    users,
    audit,
    rateLimiter,
    invite: new InviteStreamShare({ shares, users, audit, rateLimiter }),
    list: new ListStreamShares({ shares }),
    revoke: new RevokeStreamShare({ shares, audit }),
  };
}

describe("stream share owner use cases (STH-70)", () => {
  it("invites with uniform body for known and unknown emails; audits create only", async () => {
    const s = stack();
    const now = new Date("2026-12-09T12:00:00.000Z");
    const unknown = await s.invite.execute({
      ownerId: OWNER,
      streamId: STREAM,
      email: "Brand.New@Example.com",
      now,
    });
    const known = await s.invite.execute({
      ownerId: OWNER,
      streamId: STREAM,
      email: "Kid@Example.com",
      now,
    });
    expect(unknown).not.toHaveProperty("id");
    expect(known).not.toHaveProperty("id");
    expect({ ...unknown, invitee_email: "X" }).toEqual({ ...known, invitee_email: "X" });
    expect(unknown).toEqual({
      stream_id: STREAM,
      invitee_email: "brand.new@example.com",
      status: "pending",
      invited_at: "2026-12-09T12:00:00.000Z",
      expires_at: "2026-12-23T12:00:00.000Z",
      accepted_at: null,
      ended_at: null,
      last_read_at: null,
    });
    expect(s.audit.rows.map((r) => r.action)).toEqual(["share.invite", "share.invite"]);

    const listed = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(listed).toHaveLength(2);
    const kid = listed.find((row) => row.inviteeEmail === "kid@example.com");
    expect(kid?.granteeId).toBe(GRANTEE);
    const brand = listed.find((row) => row.inviteeEmail === "brand.new@example.com");
    expect(brand?.granteeId).toBeNull();
  });

  it("rejects self-invite and returns not_found for foreign stream", async () => {
    const s = stack();
    await expect(
      s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "Alice@Example.com" }),
    ).rejects.toMatchObject({ code: "invalid_request", status: 400 });

    await expect(
      s.invite.execute({
        ownerId: OWNER,
        streamId: "00000000-0000-4000-8000-0000000000ff",
        email: "other@example.com",
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });

  it("duplicate invite returns identical uniform body without a second audit", async () => {
    const s = stack();
    const now = new Date("2026-12-09T12:00:00.000Z");
    const first = await s.invite.execute({
      ownerId: OWNER,
      streamId: STREAM,
      email: "dup@example.com",
      now,
    });
    const second = await s.invite.execute({
      ownerId: OWNER,
      streamId: STREAM,
      email: "Dup@Example.com",
      now,
    });
    expect(second).toEqual(first);
    expect(s.audit.rows).toHaveLength(1);
    const listed = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(listed).toHaveLength(1);
  });

  it("enforces invite rate limit and share caps with ShareError 429", async () => {
    const s = stack();
    s.rateLimiter.allowed = false;
    await expect(
      s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "x@example.com" }),
    ).rejects.toMatchObject({ code: "rate_limited", status: 429 });

    s.rateLimiter.allowed = true;
    for (let i = 0; i < 10; i += 1) {
      await s.invite.execute({
        ownerId: OWNER,
        streamId: STREAM,
        email: `cap${i}@example.com`,
      });
    }
    await expect(
      s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "overflow@example.com" }),
    ).rejects.toBeInstanceOf(ShareError);
    await expect(
      s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "overflow@example.com" }),
    ).rejects.toMatchObject({ code: "rate_limited", status: 429 });
  });

  it("revokes idempotently and audits only the first revoke", async () => {
    const s = stack();
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(share).toBeDefined();

    await s.revoke.execute({ ownerId: OWNER, streamId: STREAM, shareId: share!.id });
    await s.revoke.execute({ ownerId: OWNER, streamId: STREAM, shareId: share!.id });
    expect(s.audit.rows.filter((r) => r.action === "share.revoke")).toHaveLength(1);

    const after = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(after[0]?.status).toBe("revoked");
  });
});
