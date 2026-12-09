import { describe, expect, it } from "vitest";
import {
  InviteStreamShare,
  LeaveStreamShare,
  ListIncomingShares,
  ListStreamShares,
  RespondStreamShare,
  RevokeStreamShare,
} from "../../src/application/use-cases/index.js";
import type { RateLimitDecision } from "../../src/domain/device/types.js";
import { InfrastructureError } from "../../src/domain/errors.js";
import { ShareError } from "../../src/domain/share/index.js";
import type { AuditRepository } from "../../src/ports/outbound/audit-repository.js";
import type { ShareInviteRateLimiter } from "../../src/ports/outbound/share-invite-rate-limiter.js";
import { MemoryShareRepository, MemoryUserRepository } from "./fakes/memory-ports.js";

const OWNER = "00000000-0000-4000-8000-0000000000aa";
const GRANTEE = "00000000-0000-4000-8000-0000000000bb";
const OTHER = "00000000-0000-4000-8000-0000000000dd";
const STREAM = "00000000-0000-4000-8000-0000000000cc";

class MemoryAudit implements AuditRepository {
  readonly rows: Array<{
    action: string;
    streamId?: string | null;
    ownerId: string;
    actorId: string;
  }> = [];
  async append(input: {
    ownerId: string;
    actorType: string;
    actorId: string;
    action: string;
    streamId?: string | null;
  }): Promise<void> {
    this.rows.push({
      action: input.action,
      streamId: input.streamId ?? null,
      ownerId: input.ownerId,
      actorId: input.actorId,
    });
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
  void users.create({
    ownerId: OTHER,
    email: "other@example.com",
    mfaEnrolled: true,
    lastAuthMethod: "pwd",
    displayName: "Other",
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
    listIncoming: new ListIncomingShares({ shares }),
    respond: new RespondStreamShare({ shares }),
    leave: new LeaveStreamShare({ shares }),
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

describe("stream share grantee use cases (STH-71)", () => {
  it("only the invited grantee can accept; second user gets 404", async () => {
    const s = stack();
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(share?.granteeId).toBe(GRANTEE);

    await expect(
      s.respond.execute({ viewerId: OTHER, shareId: share!.id, accept: true }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });

    const accepted = await s.respond.execute({
      viewerId: GRANTEE,
      shareId: share!.id,
      accept: true,
    });
    expect(accepted.status).toBe("active");
    expect(accepted.acceptedAt).toBeTruthy();
    expect(s.shares.transitionAudits.filter((r) => r.action === "share.accept")).toEqual([
      expect.objectContaining({ ownerId: OWNER, actorId: GRANTEE, streamId: STREAM }),
    ]);
  });

  it("audits against share.ownerId even when another account shares the owner email (STH-101)", async () => {
    const s = stack();
    // Second account with the same email as the real owner (non-unique users.email).
    await s.users.create({
      ownerId: "00000000-0000-4000-8000-0000000000ee",
      email: "alice@example.com",
      mfaEnrolled: true,
      lastAuthMethod: "pwd",
      displayName: "Alice Twin",
    });
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });

    await s.respond.execute({ viewerId: GRANTEE, shareId: share!.id, accept: true });
    await s.leave.execute({ viewerId: GRANTEE, shareId: share!.id });

    expect(s.shares.transitionAudits.map((r) => r.ownerId)).toEqual([OWNER, OWNER]);
    expect(
      s.shares.transitionAudits.every((r) => r.ownerId !== "00000000-0000-4000-8000-0000000000ee"),
    ).toBe(true);
  });

  it("audit failure rolls back the state change (STH-101)", async () => {
    const s = stack();
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    s.shares.faultAfterTransition = true;

    await expect(
      s.respond.execute({ viewerId: GRANTEE, shareId: share!.id, accept: true }),
    ).rejects.toBeInstanceOf(InfrastructureError);

    const after = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(after[0]?.status).toBe("pending");
    expect(s.shares.transitionAudits).toHaveLength(0);
  });

  it("claims unbound invite on login email match; accept still required", async () => {
    const s = stack();
    await s.invite.execute({
      ownerId: OWNER,
      streamId: STREAM,
      email: "new.user@example.com",
    });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(share?.granteeId).toBeNull();

    const claimed = await s.shares.claimPending({
      viewerId: OTHER,
      accountEmail: "New.User@Example.com",
    });
    expect(claimed).toEqual([{ shareId: share!.id, streamId: STREAM }]);

    const incoming = await s.listIncoming.execute({ viewerId: OTHER });
    expect(incoming).toHaveLength(1);
    expect(incoming[0]?.status).toBe("pending");

    const accepted = await s.respond.execute({
      viewerId: OTHER,
      shareId: share!.id,
      accept: true,
    });
    expect(accepted.status).toBe("active");
  });

  it("expired invite cannot be accepted (uniform 404; hits respond expiry guard)", async () => {
    const s = stack();
    await s.invite.execute({
      ownerId: OWNER,
      streamId: STREAM,
      email: "kid@example.com",
      now: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000),
    });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    expect(share?.status).toBe("expired");

    // Still listed as expired; respond() applies the expires_at > now() guard.
    await expect(
      s.respond.execute({ viewerId: GRANTEE, shareId: share!.id, accept: true }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(s.shares.transitionAudits).toHaveLength(0);
    expect(s.shares.shares.get(share!.id)?.status).toBe("pending");
  });

  it("re-invite after decline needs a fresh accept; audits decline in owner log", async () => {
    const s = stack();
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [first] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });

    const declined = await s.respond.execute({
      viewerId: GRANTEE,
      shareId: first!.id,
      accept: false,
    });
    expect(declined.status).toBe("declined");
    expect(s.shares.transitionAudits.filter((r) => r.action === "share.decline")).toEqual([
      expect.objectContaining({ ownerId: OWNER, actorId: GRANTEE }),
    ]);

    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const listed = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    const pending = listed.find((row) => row.status === "pending");
    expect(pending?.id).not.toBe(first!.id);

    const accepted = await s.respond.execute({
      viewerId: GRANTEE,
      shareId: pending!.id,
      accept: true,
    });
    expect(accepted.status).toBe("active");
  });

  it("leave ends active share with owner audit; second leave and foreign leave are 404", async () => {
    const s = stack();
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });
    await s.respond.execute({ viewerId: GRANTEE, shareId: share!.id, accept: true });

    await expect(s.leave.execute({ viewerId: OTHER, shareId: share!.id })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
    expect(s.shares.shares.get(share!.id)?.status).toBe("active");

    await s.leave.execute({ viewerId: GRANTEE, shareId: share!.id });
    expect(s.shares.transitionAudits.filter((r) => r.action === "share.leave")).toEqual([
      expect.objectContaining({ ownerId: OWNER, actorId: GRANTEE, streamId: STREAM }),
    ]);

    await expect(s.leave.execute({ viewerId: GRANTEE, shareId: share!.id })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });

    const incoming = await s.listIncoming.execute({ viewerId: GRANTEE });
    expect(incoming).toHaveLength(0);
  });

  it("foreign decline leaves the share pending", async () => {
    const s = stack();
    await s.invite.execute({ ownerId: OWNER, streamId: STREAM, email: "kid@example.com" });
    const [share] = await s.list.execute({ ownerId: OWNER, streamId: STREAM });

    await expect(
      s.respond.execute({ viewerId: OTHER, shareId: share!.id, accept: false }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(s.shares.shares.get(share!.id)?.status).toBe("pending");
    expect(s.shares.transitionAudits).toHaveLength(0);
  });
});
