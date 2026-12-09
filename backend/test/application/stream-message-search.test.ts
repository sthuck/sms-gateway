import { describe, expect, it } from "vitest";
import { ListStreamMessages } from "../../src/application/use-cases/index.js";
import { MAX_MESSAGE_SEARCH_QUERY_LEN } from "../../src/application/body-search.js";
import { StreamError } from "../../src/domain/stream/errors.js";
import type { RateLimitDecision } from "../../src/domain/device/types.js";
import type { ShareReadRateLimiter } from "../../src/ports/outbound/share-read-rate-limiter.js";
import type { StreamShare } from "../../src/domain/share/types.js";
import type { BodyCodec, BodyCodecContext } from "../../src/ports/outbound/body-codec.js";
import {
  MemoryBodyCodec,
  MemoryShareRepository,
  MemoryStreamRepository,
} from "./fakes/memory-ports.js";

const OWNER = "00000000-0000-4000-8000-0000000000aa";
const GRANTEE = "00000000-0000-4000-8000-0000000000bb";
const STRANGER = "00000000-0000-4000-8000-0000000000cc";
const DEVICE = "11111111-1111-4111-8111-111111111111";
const codec = new MemoryBodyCodec();

class AllowAllShareReads implements ShareReadRateLimiter {
  calls = 0;
  async checkReadAllowed(_viewerId: string): Promise<RateLimitDecision> {
    this.calls += 1;
    return { allowed: true, limit: 120, remaining: 119, resetSec: 60, retryAfterSec: 0 };
  }
}

class CountingBodyCodec implements BodyCodec {
  decodeCalls = 0;
  async encode(ctx: BodyCodecContext, plaintext: string): Promise<Uint8Array> {
    return codec.encode(ctx, plaintext);
  }
  async decode(ctx: BodyCodecContext, ciphertext: Uint8Array): Promise<string> {
    this.decodeCalls += 1;
    return codec.decode(ctx, ciphertext);
  }
}

/** Advances a shared fake clock on each decode — no wall-clock sleeps. */
class ClockSteppingBodyCodec implements BodyCodec {
  constructor(
    private readonly clock: { nowMs: number },
    private readonly stepMs: number,
  ) {}
  async encode(ctx: BodyCodecContext, plaintext: string): Promise<Uint8Array> {
    return codec.encode(ctx, plaintext);
  }
  async decode(ctx: BodyCodecContext, ciphertext: Uint8Array): Promise<string> {
    this.clock.nowMs += this.stepMs;
    return codec.decode(ctx, ciphertext);
  }
}

function listMessages(
  streams: MemoryStreamRepository,
  shares: MemoryShareRepository = new MemoryShareRepository(),
  overrides: {
    maxSearchScan?: number;
    searchBudgetMs?: number;
    bodyCodec?: BodyCodec;
    shareReadRateLimiter?: ShareReadRateLimiter;
    now?: () => number;
  } = {},
) {
  return new ListStreamMessages({
    streams,
    shares,
    bodyCodec: overrides.bodyCodec ?? codec,
    shareReadRateLimiter: overrides.shareReadRateLimiter ?? new AllowAllShareReads(),
    ...(overrides.maxSearchScan !== undefined ? { maxSearchScan: overrides.maxSearchScan } : {}),
    ...(overrides.searchBudgetMs !== undefined ? { searchBudgetMs: overrides.searchBudgetMs } : {}),
    ...(overrides.now !== undefined ? { now: overrides.now } : {}),
  });
}

async function createOwnedStream(
  streams: MemoryStreamRepository,
  name = "Search",
): Promise<string> {
  const created = await streams.insert({
    ownerId: OWNER,
    name,
    mode: "rules",
    rulesJson: [],
    aiPrompt: null,
  });
  return created.id;
}

async function seedMember(
  streams: MemoryStreamRepository,
  streamId: string,
  opts: {
    id: string;
    body: string;
    receivedAt: Date;
    membershipSeq?: number;
    deviceMsgId?: string;
  },
): Promise<void> {
  const deviceMsgId = opts.deviceMsgId ?? `msg-${opts.id}`;
  streams.seedMembership(streamId, {
    id: opts.id,
    sender: "+1555",
    bodyCiphertext: await codec.encode(
      { ownerId: OWNER, deviceId: DEVICE, deviceMsgId },
      opts.body,
    ),
    receivedAt: opts.receivedAt,
    deviceId: DEVICE,
    deviceMsgId,
    simSlot: 0,
    direction: "inbound",
    matchedBy: "rule",
    confidence: 1,
    streamVersion: 1,
    ...(opts.membershipSeq !== undefined ? { membershipSeq: opts.membershipSeq } : {}),
  });
}

function seedShare(
  shares: MemoryShareRepository,
  streamId: string,
  granteeId: string,
  status: StreamShare["status"],
): void {
  shares.seedStreamMeta(streamId, {
    name: "Shared",
    ownerDisplayName: "Owner",
    ownerEmail: "owner@example.com",
  });
  const share: StreamShare = {
    id: `10000000-0000-4000-8000-${status === "active" ? "000000000001" : status === "pending" ? "000000000002" : "000000000003"}`,
    ownerId: OWNER,
    streamId,
    inviteeEmail: "grantee@example.com",
    granteeId,
    status,
    invitedAt: new Date(),
    expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    acceptedAt: status === "active" ? new Date() : null,
    endedAt: status === "revoked" ? new Date() : null,
    endedBy: status === "revoked" ? OWNER : null,
    lastReadAt: null,
  };
  shares.shares.set(share.id, share);
}

describe("ListStreamMessages body search (STH-91)", () => {
  it("does not return a matching message that is outside the stream", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    await seedMember(streams, streamId, {
      id: "00000000-0000-4000-8000-000000000001",
      body: "member OTP 111",
      receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, 1)),
    });
    // Same owner, matching body, but membership on a different stream only.
    const otherStreamId = await createOwnedStream(streams, "Other");
    const orphanId = "00000000-0000-4000-8000-000000000099";
    await seedMember(streams, otherStreamId, {
      id: orphanId,
      body: "orphan OTP 999",
      receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, 2)),
    });

    const list = listMessages(streams);
    const result = await list.execute({ ownerId: OWNER, streamId, q: "OTP", limit: 10 });
    expect(result.shared).toBe(false);
    expect(result.messages.map((m) => m.id)).toEqual(["00000000-0000-4000-8000-000000000001"]);
    expect(result.messages.map((m) => m.body)).toEqual(["member OTP 111"]);
    expect(result.messages.some((m) => m.id === orphanId)).toBe(false);
  });

  it("returns matching members in received_at order with paging", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    for (let i = 0; i < 5; i += 1) {
      await seedMember(streams, streamId, {
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        body: i % 2 === 0 ? `needle ${i}` : `other ${i}`,
        receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, i)),
      });
    }

    const list = listMessages(streams);
    const page1 = await list.execute({
      ownerId: OWNER,
      streamId,
      q: "needle",
      limit: 2,
      order: "received_at",
    });
    expect(page1.shared).toBe(false);
    expect(page1.messages.map((m) => m.body)).toEqual(["needle 4", "needle 2"]);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await list.execute({
      ownerId: OWNER,
      streamId,
      q: "needle",
      limit: 2,
      order: "received_at",
      cursor: page1.nextCursor!,
    });
    expect(page2.messages.map((m) => m.body)).toEqual(["needle 0"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("returns matching members in sequence order with a non-null resume cursor on the last page", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    for (let i = 0; i < 5; i += 1) {
      await seedMember(streams, streamId, {
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        body: i % 2 === 0 ? `needle ${i}` : `other ${i}`,
        receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, i)),
        membershipSeq: i + 1,
      });
    }

    const list = listMessages(streams);
    const page1 = await list.execute({
      ownerId: OWNER,
      streamId,
      q: "needle",
      limit: 2,
      order: "sequence",
    });
    expect(page1.messages.map((m) => m.body)).toEqual(["needle 0", "needle 2"]);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await list.execute({
      ownerId: OWNER,
      streamId,
      q: "needle",
      limit: 2,
      order: "sequence",
      cursor: page1.nextCursor!,
    });
    expect(page2.messages.map((m) => m.body)).toEqual(["needle 4"]);
    expect(page2.nextCursor).toBeTruthy();

    await seedMember(streams, streamId, {
      id: "00000000-0000-4000-8000-000000000099",
      body: "needle late",
      receivedAt: new Date(Date.UTC(2026, 0, 1, 13, 0, 0)),
      membershipSeq: 99,
    });

    const page3 = await list.execute({
      ownerId: OWNER,
      streamId,
      q: "needle",
      limit: 2,
      order: "sequence",
      cursor: page2.nextCursor!,
    });
    expect(page3.messages.map((m) => m.body)).toEqual(["needle late"]);
    expect(page3.nextCursor).toBeTruthy();
  });

  it("returns 200 with next_cursor when the scan budget runs out and continues", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    const maxSearchScan = 5;
    for (let i = 0; i < 12; i += 1) {
      await seedMember(streams, streamId, {
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        body: i === 0 || i === 11 ? "needle" : `other-${i}`,
        receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, i)),
      });
    }

    const list = listMessages(streams, new MemoryShareRepository(), {
      maxSearchScan,
      searchBudgetMs: 60_000,
    });
    const page1 = await list.execute({ ownerId: OWNER, streamId, q: "needle", limit: 10 });
    expect(page1.messages.map((m) => m.body)).toEqual(["needle"]);
    expect(page1.nextCursor).toBeTruthy();

    const found: string[] = [...page1.messages.map((m) => m.body)];
    let cursor = page1.nextCursor;
    let pages = 1;
    while (cursor && pages < 5) {
      const page = await list.execute({
        ownerId: OWNER,
        streamId,
        q: "needle",
        limit: 10,
        cursor,
      });
      found.push(...page.messages.map((m) => m.body));
      cursor = page.nextCursor;
      pages += 1;
    }
    expect(found.filter((b) => b === "needle")).toHaveLength(2);
    expect(pages).toBeGreaterThan(1);
  });

  it("returns 200 with next_cursor when the wall-clock budget expires mid-scan", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    // Browse is newest-first: put the only match at the oldest timestamp so it
    // is scanned last, after the budget trips on the slower newer non-matches.
    for (let i = 0; i < 6; i += 1) {
      await seedMember(streams, streamId, {
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        body: i === 0 ? "needle-late" : `other-${i}`,
        receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, i)),
      });
    }

    const clock = { nowMs: 0 };
    const list = listMessages(streams, new MemoryShareRepository(), {
      bodyCodec: new ClockSteppingBodyCodec(clock, 40),
      searchBudgetMs: 50,
      maxSearchScan: 500,
      now: () => clock.nowMs,
    });
    const page1 = await list.execute({ ownerId: OWNER, streamId, q: "needle", limit: 10 });
    expect(page1.messages.map((m) => m.body)).not.toContain("needle-late");
    expect(page1.nextCursor).toBeTruthy();

    const found: string[] = [...page1.messages.map((m) => m.body)];
    let cursor = page1.nextCursor;
    let pages = 1;
    while (cursor && !found.includes("needle-late") && pages < 8) {
      const page = await list.execute({
        ownerId: OWNER,
        streamId,
        q: "needle",
        limit: 10,
        cursor,
      });
      found.push(...page.messages.map((m) => m.body));
      cursor = page.nextCursor;
      pages += 1;
    }
    expect(found).toContain("needle-late");
    expect(pages).toBeGreaterThan(1);
  });

  it("empty sequence+q page still returns a resume next_cursor past the scanned window", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    for (let i = 0; i < 6; i += 1) {
      await seedMember(streams, streamId, {
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        body: i === 5 ? "needle-late" : `other-${i}`,
        receivedAt: new Date(Date.UTC(2026, 0, 1, 12, 0, i)),
        membershipSeq: i + 1,
      });
    }

    const list = listMessages(streams, new MemoryShareRepository(), {
      maxSearchScan: 3,
      searchBudgetMs: 60_000,
    });
    const page1 = await list.execute({
      ownerId: OWNER,
      streamId,
      q: "needle",
      limit: 10,
      order: "sequence",
    });
    expect(page1.messages).toEqual([]);
    expect(page1.nextCursor).toBeTruthy();

    const found: string[] = [];
    let cursor = page1.nextCursor;
    let pages = 1;
    while (cursor && !found.includes("needle-late") && pages < 6) {
      const page = await list.execute({
        ownerId: OWNER,
        streamId,
        q: "needle",
        limit: 10,
        order: "sequence",
        cursor,
      });
      found.push(...page.messages.map((m) => m.body));
      cursor = page.nextCursor;
      pages += 1;
    }
    expect(found).toContain("needle-late");
    expect(pages).toBeGreaterThan(1);
  });

  it("rejects shared grantee with q uniformly (match and no-match)", async () => {
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const streamId = await createOwnedStream(streams);
    await seedMember(streams, streamId, {
      id: "00000000-0000-4000-8000-000000000001",
      body: "secret OTP",
      receivedAt: new Date(Date.UTC(2026, 0, 1)),
    });
    seedShare(shares, streamId, GRANTEE, "active");
    shares.seedMessages(streamId, [
      {
        id: "00000000-0000-4000-8000-000000000001",
        sender: "+1555",
        bodyCiphertext: await codec.encode(
          { ownerId: OWNER, deviceId: DEVICE, deviceMsgId: "shared-1" },
          "secret OTP",
        ),
        receivedAt: new Date(Date.UTC(2026, 0, 1)),
        receivedAtUs: Date.UTC(2026, 0, 1) * 1000,
        direction: "inbound",
        deviceId: DEVICE,
        deviceMsgId: "shared-1",
        ownerId: OWNER,
        membershipSeq: 1,
      },
    ]);

    const countingCodec = new CountingBodyCodec();
    const rateLimiter = new AllowAllShareReads();
    const list = listMessages(streams, shares, {
      bodyCodec: countingCodec,
      shareReadRateLimiter: rateLimiter,
    });
    const matchErr = await list
      .execute({ ownerId: GRANTEE, streamId, q: "OTP" })
      .then(() => null)
      .catch((e: unknown) => e);
    const noMatchErr = await list
      .execute({ ownerId: GRANTEE, streamId, q: "nomatch-zzzz" })
      .then(() => null)
      .catch((e: unknown) => e);

    expect(matchErr).toBeInstanceOf(StreamError);
    expect(noMatchErr).toBeInstanceOf(StreamError);
    expect(matchErr).toMatchObject({
      code: "search_not_supported_for_shared_stream",
      status: 400,
    });
    expect(noMatchErr).toMatchObject({
      code: "search_not_supported_for_shared_stream",
      status: 400,
    });
    expect((matchErr as StreamError).message).toBe((noMatchErr as StreamError).message);
    expect(countingCodec.decodeCalls).toBe(0);
    expect(rateLimiter.calls).toBe(0);
    expect(shares.auditReads).toEqual([]);
  });

  it("returns not_found for pending or revoked grantee with q", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    await seedMember(streams, streamId, {
      id: "00000000-0000-4000-8000-000000000001",
      body: "OTP",
      receivedAt: new Date(),
    });

    for (const status of ["pending", "revoked"] as const) {
      const shares = new MemoryShareRepository();
      seedShare(shares, streamId, GRANTEE, status);
      const list = listMessages(streams, shares);
      await expect(list.execute({ ownerId: GRANTEE, streamId, q: "OTP" })).rejects.toMatchObject({
        code: "not_found",
        status: 404,
      });
    }
  });

  it("allows shared grantee without q", async () => {
    const streams = new MemoryStreamRepository();
    const shares = new MemoryShareRepository();
    const streamId = await createOwnedStream(streams);
    seedShare(shares, streamId, GRANTEE, "active");
    shares.seedMessages(streamId, [
      {
        id: "00000000-0000-4000-8000-000000000001",
        sender: "+1555",
        bodyCiphertext: await codec.encode(
          { ownerId: OWNER, deviceId: DEVICE, deviceMsgId: "shared-1" },
          "hello",
        ),
        receivedAt: new Date(Date.UTC(2026, 0, 1)),
        receivedAtUs: Date.UTC(2026, 0, 1) * 1000,
        direction: "inbound",
        deviceId: DEVICE,
        deviceMsgId: "shared-1",
        ownerId: OWNER,
        membershipSeq: 1,
      },
    ]);

    const list = listMessages(streams, shares);
    const page = await list.execute({ ownerId: GRANTEE, streamId, limit: 10 });
    expect(page.shared).toBe(true);
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]?.body).toBe("hello");
  });

  it("returns not_found for non-member with q (same as without q)", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    await seedMember(streams, streamId, {
      id: "00000000-0000-4000-8000-000000000001",
      body: "OTP",
      receivedAt: new Date(),
    });
    const list = listMessages(streams);

    await expect(list.execute({ ownerId: STRANGER, streamId, q: "OTP" })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
    await expect(list.execute({ ownerId: STRANGER, streamId })).rejects.toMatchObject({
      code: "not_found",
      status: 404,
    });
  });

  it("validates q length boundaries (empty, max-1, max, max+1)", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    await seedMember(streams, streamId, {
      id: "00000000-0000-4000-8000-000000000001",
      body: "x".repeat(MAX_MESSAGE_SEARCH_QUERY_LEN),
      receivedAt: new Date(Date.UTC(2026, 0, 1)),
    });
    const list = listMessages(streams);

    const empty = await list.execute({ ownerId: OWNER, streamId, q: "   ", limit: 10 });
    expect(empty.shared).toBe(false);
    expect(empty.messages).toHaveLength(1);

    const maxMinus = "a".repeat(MAX_MESSAGE_SEARCH_QUERY_LEN - 1);
    await expect(
      list.execute({ ownerId: OWNER, streamId, q: maxMinus, limit: 10 }),
    ).resolves.toMatchObject({ messages: [] });

    const atMax = "a".repeat(MAX_MESSAGE_SEARCH_QUERY_LEN);
    // Body is all x's — no match for a's; still valid.
    await expect(
      list.execute({ ownerId: OWNER, streamId, q: atMax, limit: 10 }),
    ).resolves.toMatchObject({ messages: [] });

    await expect(
      list.execute({
        ownerId: OWNER,
        streamId,
        q: "a".repeat(MAX_MESSAGE_SEARCH_QUERY_LEN + 1),
        limit: 10,
      }),
    ).rejects.toMatchObject({
      code: "invalid_request",
      status: 400,
      errors: [{ path: "q" }],
    });
  });

  it("rejects non-string q with 400", async () => {
    const streams = new MemoryStreamRepository();
    const streamId = await createOwnedStream(streams);
    const list = listMessages(streams);
    await expect(
      list.execute({ ownerId: OWNER, streamId, q: ["a", "b"] as unknown as string }),
    ).rejects.toMatchObject({ code: "invalid_request", status: 400 });
  });
});
