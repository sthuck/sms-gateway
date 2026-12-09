import { describe, expect, it } from "vitest";
import {
  GetStream,
  ListStreamMessages,
  ListStreams,
  MAX_STREAM_LIST_LIMIT,
} from "../../src/application/use-cases/index.js";
import type { RateLimitDecision } from "../../src/domain/device/types.js";
import { ShareError } from "../../src/domain/share/index.js";
import type { ShareReadRateLimiter } from "../../src/ports/outbound/share-read-rate-limiter.js";
import {
  MemoryBodyCodec,
  MemoryShareRepository,
  MemoryStreamRepository,
} from "./fakes/memory-ports.js";

const OWNER = "00000000-0000-4000-8000-0000000000aa";
const GRANTEE = "00000000-0000-4000-8000-0000000000bb";
const STREAM = "00000000-0000-4000-8000-0000000000cc";
const STREAM_B = "00000000-0000-4000-8000-0000000000c2";
const MSG = "00000000-0000-4000-8000-0000000000m1";
const DEVICE = "00000000-0000-4000-8000-0000000000d1";

class MemoryReadLimiter implements ShareReadRateLimiter {
  allowed = true;
  calls = 0;
  async checkReadAllowed(_viewerId: string): Promise<RateLimitDecision> {
    this.calls += 1;
    if (!this.allowed) {
      return { allowed: false, limit: 120, remaining: 0, resetSec: 60, retryAfterSec: 60 };
    }
    return { allowed: true, limit: 120, remaining: 119, resetSec: 60, retryAfterSec: 0 };
  }
}

describe("shared stream list/get/messages use cases (STH-73)", () => {
  it("merges owned and shared streams; shared omit rules", async () => {
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const created = await streams.insert({
      ownerId: OWNER,
      name: "Own",
      mode: "rules",
      rulesJson: [],
      aiPrompt: null,
    });
    shares.seedStreamMeta(STREAM, {
      name: "Shared",
      ownerDisplayName: "Alice",
      ownerEmail: "alice@example.com",
      mode: "rules",
      version: 2,
      backfillStatus: "completed",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    const inserted = await shares.insert({
      ownerId: OWNER,
      streamId: STREAM,
      inviteeEmail: "kid@example.com",
      granteeId: GRANTEE,
    });
    expect(inserted?.outcome).toBe("created");
    if (inserted?.outcome === "created") {
      inserted.share.status = "active";
      inserted.share.acceptedAt = new Date();
    }

    const list = new ListStreams({ streams, shares });
    const forOwner = await list.execute({ ownerId: OWNER });
    expect(forOwner.map((s) => ({ id: s.id, shared: s.shared }))).toEqual([
      { id: created.id, shared: false },
    ]);

    const forGrantee = await list.execute({ ownerId: GRANTEE });
    expect(forGrantee).toHaveLength(1);
    expect(forGrantee[0]).toMatchObject({
      shared: true,
      id: STREAM,
      name: "Shared",
      owner: { displayName: "Alice", email: "alice@example.com" },
    });
    expect(forGrantee[0]).not.toHaveProperty("rulesJson");
    expect(forGrantee[0]).not.toHaveProperty("aiPrompt");

    const get = new GetStream({ streams, shares });
    const shared = await get.execute({ ownerId: GRANTEE, streamId: STREAM });
    expect(shared.shared).toBe(true);
    await expect(get.execute({ ownerId: GRANTEE, streamId: created.id })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
  });

  it("STH-106: limit applies to merged own+shared list (own first) and rejects 201", async () => {
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const list = new ListStreams({ streams, shares });

    await expect(list.execute({ ownerId: GRANTEE, limit: 199 })).resolves.toEqual([]);
    await expect(list.execute({ ownerId: GRANTEE, limit: 200 })).resolves.toEqual([]);
    await expect(list.execute({ ownerId: GRANTEE, limit: 201 })).rejects.toMatchObject({
      code: "invalid_request",
      status: 400,
      errors: [{ path: "limit" }],
    });
    await expect(
      list.execute({ ownerId: GRANTEE, limit: MAX_STREAM_LIST_LIMIT + 1 }),
    ).rejects.toMatchObject({ code: "invalid_request", status: 400 });

    const ownOlder = await streams.insert({
      ownerId: GRANTEE,
      name: "Own older",
      mode: "rules",
      rulesJson: [],
      aiPrompt: null,
    });
    const ownNewer = await streams.insert({
      ownerId: GRANTEE,
      name: "Own newer",
      mode: "rules",
      rulesJson: [],
      aiPrompt: null,
    });
    ownOlder.createdAt = new Date("2026-01-01T00:00:00.000Z");
    ownNewer.createdAt = new Date("2026-01-02T00:00:00.000Z");

    for (const [id, name, acceptedAt] of [
      [STREAM, "Shared older", "2026-01-03T00:00:00.000Z"],
      [STREAM_B, "Shared newer", "2026-01-04T00:00:00.000Z"],
    ] as const) {
      shares.seedStreamMeta(id, {
        name,
        ownerDisplayName: "Alice",
        ownerEmail: "alice@example.com",
        mode: "rules",
        version: 1,
        backfillStatus: "completed",
        createdAt: new Date(acceptedAt),
        updatedAt: new Date(acceptedAt),
      });
      const inserted = await shares.insert({
        ownerId: OWNER,
        streamId: id,
        inviteeEmail: "kid@example.com",
        granteeId: GRANTEE,
      });
      expect(inserted?.outcome).toBe("created");
      if (inserted?.outcome === "created") {
        inserted.share.status = "active";
        inserted.share.acceptedAt = new Date(acceptedAt);
      }
    }

    const capped = await list.execute({ ownerId: GRANTEE, limit: 3 });
    expect(capped).toHaveLength(3);
    expect(capped.map((s) => ({ id: s.id, shared: s.shared, name: s.name }))).toEqual([
      { id: ownNewer.id, shared: false, name: "Own newer" },
      { id: ownOlder.id, shared: false, name: "Own older" },
      { id: STREAM_B, shared: true, name: "Shared newer" },
    ]);

    const onlyOwn = await list.execute({ ownerId: GRANTEE, limit: 2 });
    expect(onlyOwn.map((s) => s.id)).toEqual([ownNewer.id, ownOlder.id]);
    expect(onlyOwn.every((s) => s.shared === false)).toBe(true);
  });

  it("STH-106/STH-102: merge 150 own + 100 shared at limit 200 and 100 (own-first, id tiebreak)", async () => {
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const list = new ListStreams({ streams, shares });

    const sameCreatedAt = new Date("2026-06-01T00:00:00.000Z");
    const ownIds: string[] = [];
    for (let i = 0; i < 150; i += 1) {
      const created = await streams.insert({
        ownerId: GRANTEE,
        name: `Own ${i}`,
        mode: "rules",
        rulesJson: [],
        aiPrompt: null,
      });
      created.createdAt = sameCreatedAt;
      ownIds.push(created.id);
    }
    // Stable id DESC among equal created_at (matches Postgres ORDER BY created_at DESC, id DESC).
    const ownSorted = [...ownIds].sort((a, b) => (b < a ? -1 : b > a ? 1 : 0));

    const sharedIds: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const streamId = `30000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const acceptedAt = new Date(Date.UTC(2026, 0, 1) + i * 60_000);
      shares.seedStreamMeta(streamId, {
        name: `Shared ${i}`,
        ownerDisplayName: "Alice",
        ownerEmail: "alice@example.com",
        mode: "rules",
        version: 1,
        backfillStatus: "completed",
        createdAt: acceptedAt,
        updatedAt: acceptedAt,
      });
      const inserted = await shares.insert({
        ownerId: OWNER,
        streamId,
        inviteeEmail: "kid@example.com",
        granteeId: GRANTEE,
      });
      expect(inserted?.outcome).toBe("created");
      if (inserted?.outcome === "created") {
        inserted.share.status = "active";
        inserted.share.acceptedAt = acceptedAt;
      }
      sharedIds.push(streamId);
    }
    // acceptedAt increases with i → newest first is reverse insertion order.
    const sharedByAcceptedDesc = [...sharedIds].reverse();

    const at200 = await list.execute({ ownerId: GRANTEE, limit: 200 });
    expect(at200).toHaveLength(200);
    expect(at200.slice(0, 150).every((s) => s.shared === false)).toBe(true);
    expect(at200.slice(150).every((s) => s.shared === true)).toBe(true);
    expect(at200.slice(0, 150).map((s) => s.id)).toEqual(ownSorted);
    expect(at200.slice(150).map((s) => s.id)).toEqual(sharedByAcceptedDesc.slice(0, 50));

    const at100 = await list.execute({ ownerId: GRANTEE, limit: 100 });
    expect(at100).toHaveLength(100);
    expect(at100.every((s) => s.shared === false)).toBe(true);
    expect(at100.map((s) => s.id)).toEqual(ownSorted.slice(0, 100));
    // Tiebreak stability: re-list yields the same ids in the same order.
    const at100Again = await list.execute({ ownerId: GRANTEE, limit: 100 });
    expect(at100Again.map((s) => s.id)).toEqual(at100.map((s) => s.id));
  });

  it("reads shared messages with owner DEK context and rate-limits", async () => {
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const codec = new MemoryBodyCodec();
    const rateLimiter = new MemoryReadLimiter();
    shares.seedStreamMeta(STREAM, {
      name: "Shared",
      ownerDisplayName: "Alice",
      ownerEmail: "alice@example.com",
    });
    const inserted = await shares.insert({
      ownerId: OWNER,
      streamId: STREAM,
      inviteeEmail: "kid@example.com",
      granteeId: GRANTEE,
    });
    if (inserted?.outcome === "created") {
      inserted.share.status = "active";
      inserted.share.acceptedAt = new Date();
    }
    const receivedAt = new Date("2026-01-01T00:00:00.000Z");
    shares.seedMessages(STREAM, [
      {
        id: MSG,
        sender: "+1",
        bodyCiphertext: new TextEncoder().encode("hello"),
        receivedAt,
        receivedAtUs: receivedAt.getTime() * 1000,
        direction: "inbound",
        deviceId: DEVICE,
        deviceMsgId: "m1",
        ownerId: OWNER,
        membershipSeq: 1,
      },
    ]);

    const useCase = new ListStreamMessages({
      streams,
      shares,
      bodyCodec: codec,
      shareReadRateLimiter: rateLimiter,
    });
    const page = await useCase.execute({
      ownerId: GRANTEE,
      streamId: STREAM,
      clientIp: "127.0.0.1",
    });
    expect(page.shared).toBe(true);
    expect(page.messages).toEqual([
      expect.objectContaining({
        id: MSG,
        body: "hello",
        sender: "+1",
        direction: "inbound",
        membershipSeq: 1,
      }),
    ]);
    expect(page.messages[0]).not.toHaveProperty("deviceId");
    expect(shares.auditReads).toHaveLength(1);
    expect(shares.auditReads[0]).toMatchObject({
      ownerId: OWNER,
      viewerId: GRANTEE,
      streamId: STREAM,
      messageCount: 1,
    });
    expect(rateLimiter.calls).toBe(1);

    rateLimiter.allowed = false;
    await expect(useCase.execute({ ownerId: GRANTEE, streamId: STREAM })).rejects.toBeInstanceOf(
      ShareError,
    );
    await expect(useCase.execute({ ownerId: GRANTEE, streamId: STREAM })).rejects.toMatchObject({
      code: "rate_limited",
      status: 429,
    });
  });

  it("STH-103: fake pages limit 100/101/200 for received_at and sequence without gaps", async () => {
    const TOTAL = 210;
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const codec = new MemoryBodyCodec();
    const rateLimiter = new MemoryReadLimiter();
    shares.seedStreamMeta(STREAM, {
      name: "Shared",
      ownerDisplayName: "Alice",
      ownerEmail: "alice@example.com",
    });
    const inserted = await shares.insert({
      ownerId: OWNER,
      streamId: STREAM,
      inviteeEmail: "kid@example.com",
      granteeId: GRANTEE,
    });
    if (inserted?.outcome === "created") {
      inserted.share.status = "active";
      inserted.share.acceptedAt = new Date();
    }

    const rows = [];
    for (let i = 0; i < TOTAL; i += 1) {
      const receivedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i));
      rows.push({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        sender: "+1",
        bodyCiphertext: new TextEncoder().encode(`body-${i}`),
        receivedAt,
        receivedAtUs: i,
        direction: "inbound" as const,
        deviceId: DEVICE,
        deviceMsgId: `m-${i}`,
        ownerId: OWNER,
        membershipSeq: i + 1,
      });
    }
    shares.seedMessages(STREAM, rows);
    const allIds = rows.map((r) => r.id);

    const useCase = new ListStreamMessages({
      streams,
      shares,
      bodyCodec: codec,
      shareReadRateLimiter: rateLimiter,
    });

    for (const limit of [100, 101, 200] as const) {
      const browse: string[] = [];
      let browseCursor: string | undefined;
      let browsePage = 0;
      for (;;) {
        const page = await useCase.execute({
          ownerId: GRANTEE,
          streamId: STREAM,
          limit,
          order: "received_at",
          ...(browseCursor !== undefined ? { cursor: browseCursor } : {}),
        });
        expect(page.shared).toBe(true);
        if (browsePage === 0) {
          expect(page.messages).toHaveLength(limit);
          expect(page.nextCursor).toBeTruthy();
        }
        browse.push(...page.messages.map((m) => m.id));
        if (!page.nextCursor) break;
        expect(page.messages).toHaveLength(limit);
        browseCursor = page.nextCursor;
        browsePage += 1;
      }
      expect(browse).toHaveLength(TOTAL);
      expect(new Set(browse).size).toBe(TOTAL);
      expect(browse.sort()).toEqual([...allIds].sort());

      const resume: string[] = [];
      let resumeCursor: string | undefined;
      let resumePage = 0;
      for (;;) {
        const page = await useCase.execute({
          ownerId: GRANTEE,
          streamId: STREAM,
          limit,
          order: "sequence",
          ...(resumeCursor !== undefined ? { cursor: resumeCursor } : {}),
        });
        expect(page.shared).toBe(true);
        expect(page.nextCursor).toBeTruthy();
        if (page.messages.length === 0) break;
        if (resumePage === 0) {
          expect(page.messages).toHaveLength(limit);
        }
        resume.push(...page.messages.map((m) => m.id));
        if (page.messages.length < limit) break;
        resumeCursor = page.nextCursor!;
        resumePage += 1;
      }
      expect(resume).toHaveLength(TOTAL);
      expect(new Set(resume).size).toBe(TOTAL);
      expect(resume).toEqual(allIds);
    }
  });
});
