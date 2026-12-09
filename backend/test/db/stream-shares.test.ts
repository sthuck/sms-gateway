import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createPool } from "../../src/adapters/db-postgres/pool.js";
import { PgShareRepository } from "../../src/adapters/db-postgres/share-repository.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
import { InfrastructureError } from "../../src/domain/errors.js";
import {
  MAX_PENDING_SHARES_PER_OWNER,
  MAX_SHARES_PER_STREAM,
  ShareError,
} from "../../src/domain/share/index.js";
import {
  appDatabaseUrl,
  canConnect,
  createAdminPool,
  createAppPool,
  migrateDatabaseUrl,
  resetSchema,
  runMigrations,
} from "../helpers/pg.js";

const migratorOk = await canConnect(migrateDatabaseUrl());
if (!migratorOk && process.env.CI === "true") {
  throw new Error(`Postgres migrator unreachable at ${migrateDatabaseUrl()}`);
}

describe.skipIf(!migratorOk)("stream_shares SECURITY DEFINER functions (STH-69)", () => {
  let admin: Pool;
  let app: Pool;
  let shares: PgShareRepository;

  let ownerId: string;
  let granteeId: string;
  let strangerId: string;
  let streamId: string;
  let otherStreamId: string;
  let deviceId: string;
  let msgEarlyId: string;
  let msgLateId: string;
  let msgOtherId: string;

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    app = createAppPool();
    shares = new PgShareRepository(app);

    const owner = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, display_name) VALUES ('owner@example.com', 'Owner')
         RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [owner]);

    const grantee = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, display_name) VALUES ('grantee@example.com', 'Grantee')
         RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [grantee]);

    const stranger = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email) VALUES ('stranger@example.com') RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [stranger]);

    const device = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, status) VALUES ($1, 'Phone', 'active')
         RETURNING id`,
        [owner],
      )
    ).rows[0]!.id;

    const stream = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Banks', 'rules')
         RETURNING id`,
        [owner],
      )
    ).rows[0]!.id;
    const otherStream = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Other', 'rules')
         RETURNING id`,
        [owner],
      )
    ).rows[0]!.id;

    const t1 = new Date("2026-01-01T10:00:00.000Z");
    const t2 = new Date("2026-01-02T10:00:00.000Z");
    const t3 = new Date("2026-01-03T10:00:00.000Z");

    const msgEarly = (
      await admin.query<{ id: string }>(
        `INSERT INTO messages (
           owner_id, device_id, device_msg_id, sender, body_ciphertext,
           received_at, direction
         ) VALUES (
           $1, $2, 'early', '+15550001', decode('aa', 'hex'), $3, 'inbound'
         ) RETURNING id`,
        [owner, device, t1],
      )
    ).rows[0]!.id;
    const msgLate = (
      await admin.query<{ id: string }>(
        `INSERT INTO messages (
           owner_id, device_id, device_msg_id, sender, body_ciphertext,
           received_at, direction
         ) VALUES (
           $1, $2, 'late', '+15550002', decode('bb', 'hex'), $3, 'inbound'
         ) RETURNING id`,
        [owner, device, t2],
      )
    ).rows[0]!.id;
    const msgOther = (
      await admin.query<{ id: string }>(
        `INSERT INTO messages (
           owner_id, device_id, device_msg_id, sender, body_ciphertext,
           received_at, direction
         ) VALUES (
           $1, $2, 'other', '+15550003', decode('cc', 'hex'), $3, 'outbound'
         ) RETURNING id`,
        [owner, device, t3],
      )
    ).rows[0]!.id;

    await admin.query(`UPDATE streams SET last_membership_seq = 2 WHERE id = $1`, [stream]);
    await admin.query(
      `INSERT INTO stream_membership (
         stream_id, message_id, owner_id, matched_by, stream_version, membership_seq
       ) VALUES
         ($1, $2, $3, 'rule', 1, 1),
         ($1, $4, $3, 'rule', 1, 2)`,
      [stream, msgEarly, owner, msgLate],
    );
    await admin.query(`UPDATE streams SET last_membership_seq = 1 WHERE id = $1`, [otherStream]);
    await admin.query(
      `INSERT INTO stream_membership (
         stream_id, message_id, owner_id, matched_by, stream_version, membership_seq
       ) VALUES ($1, $2, $3, 'rule', 1, 1)`,
      [otherStream, msgOther, owner],
    );

    ownerId = owner;
    granteeId = grantee;
    strangerId = stranger;
    streamId = stream;
    otherStreamId = otherStream;
    deviceId = device;
    msgEarlyId = msgEarly;
    msgLateId = msgLate;
    msgOtherId = msgOther;
  }, 120_000);

  afterAll(async () => {
    await app?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  async function clearLiveShares(forStreamId: string, forGranteeId: string): Promise<void> {
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [forStreamId, forGranteeId],
    );
  }

  async function insertShare(opts: {
    status?: "pending" | "active" | "declined" | "revoked";
    granteeId?: string | null;
    inviteeEmail?: string;
    expiresAt?: Date;
    streamId?: string;
    /** When false, do not clear an existing live share for the same grantee. */
    clearConflict?: boolean;
  }): Promise<string> {
    const targetStream = opts.streamId ?? streamId;
    const targetGrantee = opts.granteeId === undefined ? granteeId : opts.granteeId;
    const status = opts.status ?? "active";
    if (
      opts.clearConflict !== false &&
      targetGrantee != null &&
      (status === "pending" || status === "active")
    ) {
      await clearLiveShares(targetStream, targetGrantee);
    }
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO stream_shares (
         owner_id, stream_id, invitee_email, grantee_id, status, expires_at,
         accepted_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         CASE WHEN $5::share_status = 'active' THEN now() ELSE NULL END
       ) RETURNING id`,
      [
        ownerId,
        targetStream,
        (
          opts.inviteeEmail ?? `invite-${Math.random().toString(16).slice(2)}@example.com`
        ).toLowerCase(),
        targetGrantee,
        status,
        opts.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      ],
    );
    return rows[0]!.id;
  }

  it("FORCE RLS is enabled on stream_shares", async () => {
    const { rows } = await admin.query<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'stream_shares'`,
    );
    expect(rows[0]?.relrowsecurity).toBe(true);
    expect(rows[0]?.relforcerowsecurity).toBe(true);
  });

  it("share_list_incoming refuses a non-grantee viewer", async () => {
    const shareId = await insertShare({ status: "active", granteeId });
    const mine = await shares.listIncoming({ viewerId: granteeId });
    expect(mine.some((s) => s.shareId === shareId)).toBe(true);

    const other = await shares.listIncoming({ viewerId: strangerId });
    expect(other.some((s) => s.shareId === shareId)).toBe(false);
  });

  it("past-expiry pending invites read as expired for owner and invitee lists", async () => {
    const shareId = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: "expired-on-read@example.com",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const incoming = await shares.listIncoming({ viewerId: granteeId });
    const inviteeRow = incoming.find((s) => s.shareId === shareId);
    expect(inviteeRow?.status).toBe("expired");

    const ownerList = await shares.listByStream(ownerId, streamId);
    const ownerRow = ownerList?.find((s) => s.id === shareId);
    expect(ownerRow?.status).toBe("expired");

    const { rows } = await admin.query<{ status: string }>(
      `SELECT status FROM stream_shares WHERE id = $1`,
      [shareId],
    );
    expect(rows[0]?.status).toBe("pending");
  });

  it("shared_stream_list returns only active shares for the viewer", async () => {
    const activeId = await insertShare({ status: "active", granteeId });
    // Pending/revoked on otherStream so they do not collide with the live unique.
    await insertShare({ status: "pending", granteeId, streamId: otherStreamId });
    await insertShare({ status: "revoked", granteeId });

    const list = await shares.listSharedStreams(granteeId);
    expect(list.some((s) => s.shareId === activeId)).toBe(true);
    expect(list.every((s) => s.streamId === streamId || s.streamId === otherStreamId)).toBe(true);
    const active = list.find((s) => s.shareId === activeId);
    expect(active).toMatchObject({
      mode: "rules",
      version: expect.any(Number),
      backfillStatus: expect.stringMatching(/^(pending|running|completed|failed)$/),
    });
    expect(active?.createdAt).toBeInstanceOf(Date);
    expect(active?.updatedAt).toBeInstanceOf(Date);

    const strangerList = await shares.listSharedStreams(strangerId);
    expect(strangerList.some((s) => s.shareId === activeId)).toBe(false);
  });

  it("share_respond refuses non-grantee, non-pending, and expired", async () => {
    const expiredId = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: "respond-expired@example.com",
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(
      shares.respond({ viewerId: strangerId, shareId: expiredId, accept: true }),
    ).resolves.toBeNull();
    await expect(
      shares.respond({ viewerId: granteeId, shareId: expiredId, accept: true }),
    ).resolves.toBeNull();

    await admin.query(
      `UPDATE stream_shares SET status = 'revoked', ended_at = now() WHERE id = $1`,
      [expiredId],
    );

    const pendingId = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: "respond-pending@example.com",
    });
    const activeId = await insertShare({
      status: "active",
      granteeId,
      streamId: otherStreamId,
      inviteeEmail: "respond-active-other@example.com",
    });
    await expect(
      shares.respond({ viewerId: granteeId, shareId: activeId, accept: true }),
    ).resolves.toBeNull();

    const accepted = await shares.respond({
      viewerId: granteeId,
      shareId: pendingId,
      accept: true,
    });
    expect(accepted?.status).toBe("active");
    expect(accepted?.acceptedAt).toBeInstanceOf(Date);
  });

  it("share_leave refuses non-grantee and non-active", async () => {
    const activeId = await insertShare({ status: "active", granteeId });
    const pendingId = await insertShare({
      status: "pending",
      granteeId,
      streamId: otherStreamId,
      inviteeEmail: "leave-pending@example.com",
    });

    await expect(shares.leave({ viewerId: strangerId, shareId: activeId })).resolves.toBeNull();
    await expect(shares.leave({ viewerId: granteeId, shareId: pendingId })).resolves.toBeNull();

    const left = await shares.leave({ viewerId: granteeId, shareId: activeId });
    expect(left?.shareId).toBe(activeId);
  });

  it("claim_pending_shares binds by email and ignores expired", async () => {
    const email = "newuser@example.com";
    const fresh = await insertShare({
      status: "pending",
      granteeId: null,
      inviteeEmail: email,
    });
    const expired = await insertShare({
      status: "pending",
      granteeId: null,
      inviteeEmail: email,
      expiresAt: new Date(Date.now() - 1000),
      streamId: otherStreamId,
    });

    const claimed = await shares.claimPending({ viewerId: strangerId, accountEmail: email });
    expect(claimed.map((c) => c.shareId)).toContain(fresh);
    expect(claimed.map((c) => c.shareId)).not.toContain(expired);

    const { rows } = await admin.query<{ grantee_id: string | null }>(
      `SELECT grantee_id FROM stream_shares WHERE id = $1`,
      [fresh],
    );
    expect(rows[0]?.grantee_id).toBe(strangerId);
  });

  it("shared_stream_page refuses non-grantee / non-active / revoked", async () => {
    // Isolate: clear prior active shares on this stream for the grantee.
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status = 'active'`,
      [streamId, granteeId],
    );

    const activeId = await insertShare({
      status: "active",
      granteeId,
      inviteeEmail: "page-refuse@example.com",
    });

    const denied = await shares.pageMessages({
      viewerId: strangerId,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(denied.messages).toBeNull();

    // Pending-only on otherStream: no active share → null.
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status = 'active'`,
      [otherStreamId, granteeId],
    );
    await insertShare({
      status: "pending",
      granteeId,
      streamId: otherStreamId,
      inviteeEmail: "pending-page@example.com",
    });
    const pendingOnly = await shares.pageMessages({
      viewerId: granteeId,
      streamId: otherStreamId,
      limit: 10,
      order: "received_at",
    });
    expect(pendingOnly.messages).toBeNull();

    await admin.query(
      `UPDATE stream_shares SET status = 'revoked', ended_at = now() WHERE id = $1`,
      [activeId],
    );
    const revoked = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(revoked.messages).toBeNull();
  });

  it("shared_stream_page browse order returns whitelisted columns + membership_seq for full history", async () => {
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [streamId, granteeId],
    );
    await insertShare({
      status: "active",
      granteeId,
      inviteeEmail: "browse-page@example.com",
    });

    const page = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(page.messages).not.toBeNull();
    expect(page.messages!).toHaveLength(2);
    // Newest first.
    expect(page.messages!.map((m) => m.id)).toEqual([msgLateId, msgEarlyId]);
    for (const m of page.messages!) {
      expect(m.ownerId).toBe(ownerId);
      expect(m.deviceId).toBe(deviceId);
      expect(typeof m.membershipSeq).toBe("number");
      expect(m.membershipSeq).toBeGreaterThanOrEqual(1);
      expect(m.bodyCiphertext).toBeInstanceOf(Uint8Array);
      expect(Object.keys(m).sort()).toEqual(
        [
          "bodyCiphertext",
          "deviceId",
          "deviceMsgId",
          "direction",
          "id",
          "membershipSeq",
          "ownerId",
          "receivedAt",
          "receivedAtUs",
          "sender",
        ].sort(),
      );
    }
    // No cutoff: early message (pre-accept history) is included.
    expect(page.messages!.some((m) => m.id === msgEarlyId)).toBe(true);
    // Other stream membership is not visible.
    expect(page.messages!.some((m) => m.id === msgOtherId)).toBe(false);

    const { rows: audits } = await admin.query<{ action: string; message_count: number }>(
      `SELECT action, message_count FROM audit_log
       WHERE owner_id = $1 AND stream_id = $2 AND action = 'share.read'
       ORDER BY at DESC LIMIT 1`,
      [ownerId, streamId],
    );
    expect(audits[0]?.message_count).toBe(2);

    const { rows: shareRows } = await admin.query<{ last_read_at: Date | null }>(
      `SELECT last_read_at FROM stream_shares
       WHERE stream_id = $1 AND grantee_id = $2 AND status = 'active'
       ORDER BY last_read_at DESC NULLS LAST LIMIT 1`,
      [streamId, granteeId],
    );
    expect(shareRows[0]?.last_read_at).toBeInstanceOf(Date);
  });

  it("shared_stream_page sequence order resumes with exclusive afterSeq", async () => {
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [streamId, granteeId],
    );
    await insertShare({ status: "active", granteeId, inviteeEmail: "seq@example.com" });

    const first = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 1,
      order: "sequence",
    });
    expect(first.messages).toHaveLength(1);
    expect(first.messages![0]?.id).toBe(msgEarlyId);
    expect(first.messages![0]?.membershipSeq).toBe(1);

    const second = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 10,
      order: "sequence",
      afterSeq: 1,
    });
    expect(second.messages!.map((m) => m.membershipSeq)).toEqual([2]);
    expect(second.messages![0]?.id).toBe(msgLateId);
  });

  it("only one live share per (stream, grantee); revoking it removes page access", async () => {
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [streamId, granteeId],
    );
    const liveId = await insertShare({
      status: "active",
      granteeId,
      inviteeEmail: "one-live@example.com",
    });
    await expect(
      admin.query(
        `INSERT INTO stream_shares (
           owner_id, stream_id, invitee_email, grantee_id, status, expires_at, accepted_at
         ) VALUES ($1, $2, 'second-live@example.com', $3, 'active', now() + interval '7 days', now())`,
        [ownerId, streamId, granteeId],
      ),
    ).rejects.toMatchObject({ code: "23505" });

    const page = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(page.messages).not.toBeNull();

    expect(await shares.revoke(ownerId, streamId, liveId)).toBe("revoked");
    const after = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(after.messages).toBeNull();
  });

  it("STH-70: claim binds unbound invite when an expired bound pending occupies the grantee index", async () => {
    await clearLiveShares(streamId, granteeId);
    const e1 = "expired-bound@example.com";
    const e2 = "fresh-unbound@example.com";
    await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [e2, granteeId]);

    const expiredBound = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: e1,
      expiresAt: new Date(Date.now() - 60_000),
    });
    const unbound = (
      await admin.query<{ id: string }>(
        `INSERT INTO stream_shares (
           owner_id, stream_id, invitee_email, grantee_id, status, expires_at
         ) VALUES ($1, $2, $3, NULL, 'pending', now() + interval '7 days')
         RETURNING id`,
        [ownerId, streamId, e2],
      )
    ).rows[0]!.id;

    const claimed = await shares.claimPending({ viewerId: granteeId, accountEmail: e2 });
    expect(claimed.map((c) => c.shareId)).toContain(unbound);

    const { rows: bound } = await admin.query<{ grantee_id: string | null; status: string }>(
      `SELECT grantee_id, status FROM stream_shares WHERE id = $1`,
      [unbound],
    );
    expect(bound[0]?.grantee_id).toBe(granteeId);
    expect(bound[0]?.status).toBe("pending");

    const { rows: retired } = await admin.query<{ status: string }>(
      `SELECT status FROM stream_shares WHERE id = $1`,
      [expiredBound],
    );
    expect(retired[0]?.status).toBe("revoked");
  });

  it("STH-85: grantee-alias invite inserts unbound; claim skips it with no 5xx", async () => {
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [streamId, granteeId],
    );

    const e1 = "grantee-e1@example.com";
    const e2 = "grantee-e2@example.com";
    await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [e1, granteeId]);

    const first = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: e1,
      granteeId,
    });
    expect(first?.outcome).toBe("created");
    if (first?.outcome !== "created") throw new Error("expected created");
    expect(first.share.status).toBe("pending");
    const accepted = await shares.respond({
      viewerId: granteeId,
      shareId: first.share.id,
      accept: true,
    });
    expect(accepted?.status).toBe("active");

    await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [e2, granteeId]);

    // Alias email → created unbound pending (not "existing"); list would grow.
    const secondInvite = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: e2,
      granteeId,
    });
    expect(secondInvite?.outcome).toBe("created");
    if (secondInvite?.outcome !== "created") throw new Error("expected created");
    expect(secondInvite.share.inviteeEmail).toBe(e2);
    expect(secondInvite.share.granteeId).toBeNull();

    // claim_pending_shares skips the unbound invite while a live share exists (no 5xx).
    const claimed = await shares.claimPending({ viewerId: granteeId, accountEmail: e2 });
    expect(claimed.map((c) => c.shareId)).not.toContain(secondInvite.share.id);
    const { rows: unboundRows } = await admin.query<{ grantee_id: string | null }>(
      `SELECT grantee_id FROM stream_shares WHERE id = $1`,
      [secondInvite.share.id],
    );
    expect(unboundRows[0]?.grantee_id).toBeNull();

    // share_respond(accept) refuses a second live share for the same grantee/stream.
    await admin.query(`DROP INDEX stream_shares_stream_grantee_pending_active_unique`);
    let conflictingPending: string | undefined;
    try {
      conflictingPending = await insertShare({
        status: "pending",
        granteeId,
        inviteeEmail: "conflict-accept@example.com",
        clearConflict: false,
      });
      await expect(
        shares.respond({ viewerId: granteeId, shareId: conflictingPending, accept: true }),
      ).resolves.toBeNull();
      const { rows: stillPending } = await admin.query<{ status: string }>(
        `SELECT status FROM stream_shares WHERE id = $1`,
        [conflictingPending],
      );
      expect(stillPending[0]?.status).toBe("pending");
    } finally {
      if (conflictingPending) {
        await admin.query(
          `UPDATE stream_shares SET status = 'revoked', ended_at = now() WHERE id = $1`,
          [conflictingPending],
        );
      }
      await admin.query(
        `CREATE UNIQUE INDEX stream_shares_stream_grantee_pending_active_unique
         ON stream_shares (stream_id, grantee_id)
         WHERE grantee_id IS NOT NULL AND status IN ('pending', 'active')`,
      );
    }

    const { rows: live } = await admin.query<{ id: string; status: string }>(
      `SELECT id, status FROM stream_shares
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [streamId, granteeId],
    );
    const active = live.filter((r) => r.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe(first.share.id);

    expect(await shares.revoke(ownerId, streamId, first.share.id)).toBe("revoked");
    const page = await shares.pageMessages({
      viewerId: granteeId,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(page.messages).toBeNull();
  });

  it("STH-84/85: same-email duplicate returns existing; alias email creates unbound", async () => {
    await clearLiveShares(streamId, granteeId);
    const knownEmail = "known-dup@example.com";

    const firstKnown = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: knownEmail,
      granteeId,
    });
    expect(firstKnown?.outcome).toBe("created");
    if (firstKnown?.outcome !== "created") throw new Error("expected created");
    await shares.respond({
      viewerId: granteeId,
      shareId: firstKnown.share.id,
      accept: true,
    });

    const sameEmail = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: "Known-Dup@Example.com",
      granteeId,
    });
    expect(sameEmail).toEqual({ outcome: "existing" });
    expect(sameEmail).not.toHaveProperty("share");
    expect(JSON.stringify(sameEmail)).not.toContain(firstKnown.share.id);

    const alias = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: "Other.Address@Example.com",
      granteeId,
    });
    expect(alias?.outcome).toBe("created");
    if (alias?.outcome !== "created") throw new Error("expected created");
    expect(alias.share.granteeId).toBeNull();
    expect(alias.share.inviteeEmail).toBe("other.address@example.com");
  });

  it("concurrent-style unique conflict on insert returns existing, never 5xx", async () => {
    await clearLiveShares(streamId, granteeId);
    const email = "race-invite@example.com";
    const first = await shares.insert({ ownerId, streamId, inviteeEmail: email });
    expect(first?.outcome).toBe("created");

    // Second insert hits the invitee unique index; SAVEPOINT must keep the txn usable.
    const second = await shares.insert({ ownerId, streamId, inviteeEmail: email });
    expect(second).toEqual({ outcome: "existing" });

    // Same stream still writable (transaction not aborted → no InfrastructureError).
    const other = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: "race-other@example.com",
    });
    expect(other?.outcome).toBe("created");
  });

  it("concurrent double-invite hits SAVEPOINT path with no 5xx", async () => {
    await clearLiveShares(streamId, granteeId);
    const email = "race-parallel@example.com";
    const settled = await Promise.allSettled([
      shares.insert({ ownerId, streamId, inviteeEmail: email }),
      shares.insert({ ownerId, streamId, inviteeEmail: email }),
    ]);
    expect(settled.every((r) => r.status === "fulfilled")).toBe(true);
    const outcomes = settled.map((r) => (r.status === "fulfilled" ? r.value?.outcome : "rejected"));
    expect(outcomes.filter((o) => o === "created")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "existing")).toHaveLength(1);

    const stillOk = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: "race-parallel-other@example.com",
    });
    expect(stillOk?.outcome).toBe("created");
  });

  it("re-invite after expiry yields a fresh pending share with a new expires_at", async () => {
    await clearLiveShares(streamId, granteeId);
    const email = "expired-reinvite@example.com";
    const past = new Date(Date.now() - 60_000);
    const first = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: email,
      expiresAt: past,
    });
    expect(first?.outcome).toBe("created");
    if (first?.outcome !== "created") throw new Error("expected created");
    expect(first.share.status).toBe("expired");

    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const again = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: email,
      expiresAt: future,
    });
    expect(again?.outcome).toBe("created");
    if (again?.outcome !== "created") throw new Error("expected created");
    expect(again.share.id).not.toBe(first.share.id);
    expect(again.share.status).toBe("pending");
    expect(again.share.inviteeEmail).toBe(email);
    expect(again.share.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const { rows } = await admin.query<{ id: string; status: string }>(
      `SELECT id, status FROM stream_shares WHERE id = $1`,
      [first.share.id],
    );
    expect(rows[0]?.status).toBe("revoked");
  });

  it("cross-owner share insert is rejected at the DB; self-grantee maps to ShareError 400", async () => {
    const ownerB = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email) VALUES ('owner-cross-fk@example.com') RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [ownerB]);
    const streamB = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Cross', 'rules') RETURNING id`,
        [ownerB],
      )
    ).rows[0]!.id;

    await expect(
      admin.query(
        `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status)
         VALUES ($1, $2, 'cross@example.com', 'pending')`,
        [ownerId, streamB],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    await clearLiveShares(streamId, ownerId);
    await expect(
      shares.insert({
        ownerId,
        streamId,
        inviteeEmail: "self@example.com",
        granteeId: ownerId,
      }),
    ).rejects.toBeInstanceOf(ShareError);

    try {
      await shares.insert({
        ownerId,
        streamId,
        inviteeEmail: "self2@example.com",
        granteeId: ownerId,
      });
      expect.unreachable("expected ShareError");
    } catch (err) {
      expect(err).toBeInstanceOf(ShareError);
      expect(err).toMatchObject({ status: 400, code: "invalid_request" });
      expect(err).not.toMatchObject({ name: "InfrastructureError" });
    }
  });

  it("shared_stream_page clamps limit and rejects bad order (repo 400; SQL RAISE)", async () => {
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE stream_id = $1 AND grantee_id = $2 AND status IN ('pending', 'active')`,
      [streamId, granteeId],
    );
    await insertShare({
      status: "active",
      granteeId,
      inviteeEmail: "limit-order@example.com",
    });

    const { rows: clamped } = await app.query<{ id: string }>(
      `SELECT id FROM app.shared_stream_page(
         $1::uuid, $2::uuid, 1000::int, 'received_at',
         NULL::bigint, NULL::uuid, NULL::bigint, NULL::inet
       )`,
      [granteeId, streamId],
    );
    expect(clamped.length).toBeLessThanOrEqual(201);
    expect(clamped).toHaveLength(2);

    await expect(
      app.query(
        `SELECT id FROM app.shared_stream_page(
           $1::uuid, $2::uuid, 10::int, 'not-an-order',
           NULL::bigint, NULL::uuid, NULL::bigint, NULL::inet
         )`,
        [granteeId, streamId],
      ),
    ).rejects.toMatchObject({ code: "22023" });

    await expect(
      shares.pageMessages({
        viewerId: granteeId,
        streamId,
        limit: 10,
        order: "bogus" as "received_at",
      }),
    ).rejects.toMatchObject({
      name: "ShareError",
      status: 400,
      code: "invalid_request",
    });
  });

  it("owner RLS: with owner A set, stream_shares never returns owner B rows", async () => {
    const ownerB = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email) VALUES ('owner-b-rls@example.com') RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [ownerB]);
    const streamB = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'B', 'rules') RETURNING id`,
        [ownerB],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status)
       VALUES ($1, $2, 'x@example.com', 'pending')`,
      [ownerB, streamB],
    );

    await withOwner(app, ownerId, async (client) => {
      const { rows } = await client.query<{ owner_id: string }>(
        `SELECT owner_id FROM stream_shares`,
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.owner_id).toBe(ownerId);
        expect(row.owner_id).not.toBe(ownerB);
      }
    });
  });

  it("owner insert/list/revoke under withOwner", async () => {
    await clearLiveShares(streamId, granteeId);
    const created = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: "Owner.Invite@Example.com",
      granteeId,
    });
    expect(created?.outcome).toBe("created");
    if (created?.outcome !== "created") throw new Error("expected created");
    expect(created.share.inviteeEmail).toBe("owner.invite@example.com");
    expect(created.share.status).toBe("pending");
    expect(created.share.id).toBeTruthy();

    const listed = await shares.listByStream(ownerId, streamId);
    expect(listed?.some((s) => s.id === created.share.id)).toBe(true);

    const revoked = await shares.revoke(ownerId, streamId, created.share.id);
    expect(revoked).toBe("revoked");
    expect(await shares.revoke(ownerId, streamId, created.share.id)).toBe("already_ended");
  });

  it("STH-101: accept/decline/leave audit lands only on share.owner_id despite duplicate emails", async () => {
    await clearLiveShares(streamId, granteeId);
    const twin = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, display_name)
         VALUES ('owner@example.com', 'Owner Twin')
         RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [twin]);

    const countOwner = async (action: string, sid: string) =>
      withOwner(app, ownerId, async (client) => {
        const { rows } = await client.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM audit_log
           WHERE action = $1 AND stream_id = $2 AND actor_id = $3`,
          [action, sid, granteeId],
        );
        return Number(rows[0]?.n ?? 0);
      });
    const countTwin = async () =>
      withOwner(app, twin, async (client) => {
        const { rows } = await client.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM audit_log
           WHERE action IN ('share.accept', 'share.decline', 'share.leave')`,
        );
        return Number(rows[0]?.n ?? 0);
      });

    const beforeAccept = await countOwner("share.accept", streamId);
    const beforeDecline = await countOwner("share.decline", otherStreamId);
    const beforeLeave = await countOwner("share.leave", streamId);
    const beforeTwin = await countTwin();

    const pendingAccept = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: "sth101-accept@example.com",
    });
    await shares.respond({ viewerId: granteeId, shareId: pendingAccept, accept: true });

    const pendingDecline = await insertShare({
      status: "pending",
      granteeId,
      streamId: otherStreamId,
      inviteeEmail: "sth101-decline@example.com",
    });
    await shares.respond({ viewerId: granteeId, shareId: pendingDecline, accept: false });

    const activeLeave = await insertShare({
      status: "active",
      granteeId,
      inviteeEmail: "sth101-leave@example.com",
    });
    await shares.leave({ viewerId: granteeId, shareId: activeLeave });

    expect(await countOwner("share.accept", streamId)).toBe(beforeAccept + 1);
    expect(await countOwner("share.decline", otherStreamId)).toBe(beforeDecline + 1);
    expect(await countOwner("share.leave", streamId)).toBe(beforeLeave + 1);
    expect(await countTwin()).toBe(beforeTwin);
  });

  it("STH-101: audit failure rolls back share_respond (atomic with state change)", async () => {
    await clearLiveShares(streamId, granteeId);
    const pendingId = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: "sth101-atomic@example.com",
    });

    const countAccepts = () =>
      withOwner(app, ownerId, async (client) => {
        const { rows } = await client.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM audit_log
           WHERE action = 'share.accept' AND stream_id = $1 AND actor_id = $2`,
          [streamId, granteeId],
        );
        return Number(rows[0]?.n ?? 0);
      });
    const before = await countAccepts();

    await admin.query(`
      CREATE OR REPLACE FUNCTION app.sth101_fail_share_accept_audit()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $t$
      BEGIN
        IF NEW.action = 'share.accept' THEN
          RAISE EXCEPTION 'sth101 forced audit failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $t$;
      DROP TRIGGER IF EXISTS sth101_fail_share_accept_audit ON audit_log;
      CREATE TRIGGER sth101_fail_share_accept_audit
        BEFORE INSERT ON audit_log
        FOR EACH ROW
        EXECUTE FUNCTION app.sth101_fail_share_accept_audit();
    `);

    try {
      await expect(
        shares.respond({ viewerId: granteeId, shareId: pendingId, accept: true }),
      ).rejects.toBeInstanceOf(InfrastructureError);

      const status = await admin.query<{ status: string }>(
        `SELECT status FROM stream_shares WHERE id = $1`,
        [pendingId],
      );
      expect(status.rows[0]?.status).toBe("pending");
      expect(await countAccepts()).toBe(before);
    } finally {
      await admin.query(`
        DROP TRIGGER IF EXISTS sth101_fail_share_accept_audit ON audit_log;
        DROP FUNCTION IF EXISTS app.sth101_fail_share_accept_audit();
      `);
    }
  });

  it("STH-101: share_respond DB expiry guard refuses expired pending", async () => {
    await clearLiveShares(streamId, granteeId);
    const expiredId = await insertShare({
      status: "pending",
      granteeId,
      inviteeEmail: "sth101-db-expiry@example.com",
      expiresAt: new Date(Date.now() - 60_000),
    });

    // Call the definer function directly so the app-layer pending filter cannot short-circuit.
    const direct = await app.query<{ share_id: string }>(
      `SELECT share_id FROM app.share_respond($1, $2, true, NULL::inet)`,
      [granteeId, expiredId],
    );
    expect(direct.rows).toHaveLength(0);

    const row = await admin.query<{ status: string }>(
      `SELECT status FROM stream_shares WHERE id = $1`,
      [expiredId],
    );
    expect(row.rows[0]?.status).toBe("pending");
  });

  describe("invite caps race-safe (STH-107)", () => {
    async function revokeOwnerShares(forOwnerId: string): Promise<void> {
      await admin.query(
        `UPDATE stream_shares
         SET status = 'revoked', ended_at = now()
         WHERE owner_id = $1 AND status IN ('pending', 'active')`,
        [forOwnerId],
      );
    }

    async function countLive(forStreamId: string): Promise<number> {
      const { rows } = await admin.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n
         FROM stream_shares
         WHERE stream_id = $1
           AND (
             status = 'active'
             OR (status = 'pending' AND expires_at > now())
           )`,
        [forStreamId],
      );
      return Number(rows[0]?.n ?? 0);
    }

    async function countPending(forOwnerId: string): Promise<number> {
      const { rows } = await admin.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n
         FROM stream_shares
         WHERE owner_id = $1
           AND status = 'pending'
           AND expires_at > now()`,
        [forOwnerId],
      );
      return Number(rows[0]?.n ?? 0);
    }

    async function seedLiveShares(
      forStreamId: string,
      n: number,
      emailPrefix: string,
    ): Promise<void> {
      for (let i = 0; i < n; i += 1) {
        await admin.query(
          `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status, expires_at)
           VALUES ($1, $2, $3, 'pending', now() + interval '7 days')`,
          [ownerId, forStreamId, `${emailPrefix}-${i}@example.com`],
        );
      }
    }

    it("per-stream cap: max-1 / max / max+1 boundaries", async () => {
      expect(MAX_SHARES_PER_STREAM).toBe(10);
      await revokeOwnerShares(ownerId);
      const capStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'STH-107 stream cap', 'rules')
           RETURNING id`,
          [ownerId],
        )
      ).rows[0]!.id;

      await seedLiveShares(capStream, MAX_SHARES_PER_STREAM - 1, "sth107-stream-pre");
      expect(await countLive(capStream)).toBe(MAX_SHARES_PER_STREAM - 1);

      const atMax = await shares.insert({
        ownerId,
        streamId: capStream,
        inviteeEmail: "sth107-stream-at-max@example.com",
      });
      expect(atMax).toEqual(
        expect.objectContaining({ outcome: "created", share: expect.any(Object) }),
      );
      expect(await countLive(capStream)).toBe(MAX_SHARES_PER_STREAM);

      const over = await shares.insert({
        ownerId,
        streamId: capStream,
        inviteeEmail: "sth107-stream-over@example.com",
      });
      expect(over).toEqual({ outcome: "limit_exceeded", limit: "per_stream" });
      expect(await countLive(capStream)).toBe(MAX_SHARES_PER_STREAM);
    });

    it("pending-owner cap: max-1 / max / max+1 boundaries", async () => {
      expect(MAX_PENDING_SHARES_PER_OWNER).toBe(25);
      await revokeOwnerShares(ownerId);
      const streams: string[] = [];
      for (let s = 0; s < 3; s += 1) {
        streams.push(
          (
            await admin.query<{ id: string }>(
              `INSERT INTO streams (owner_id, name, mode) VALUES ($1, $2, 'rules')
               RETURNING id`,
              [ownerId, `STH-107 pending cap ${s}`],
            )
          ).rows[0]!.id,
        );
      }

      let seeded = 0;
      for (const sid of streams) {
        for (let i = 0; i < 10 && seeded < MAX_PENDING_SHARES_PER_OWNER - 1; i += 1) {
          await admin.query(
            `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status, expires_at)
             VALUES ($1, $2, $3, 'pending', now() + interval '7 days')`,
            [ownerId, sid, `sth107-pending-pre-${seeded}@example.com`],
          );
          seeded += 1;
        }
      }
      expect(seeded).toBe(MAX_PENDING_SHARES_PER_OWNER - 1);
      expect(await countPending(ownerId)).toBe(MAX_PENDING_SHARES_PER_OWNER - 1);

      const target = streams[2]!;
      const atMax = await shares.insert({
        ownerId,
        streamId: target,
        inviteeEmail: "sth107-pending-at-max@example.com",
      });
      expect(atMax?.outcome).toBe("created");
      expect(await countPending(ownerId)).toBe(MAX_PENDING_SHARES_PER_OWNER);

      const over = await shares.insert({
        ownerId,
        streamId: target,
        inviteeEmail: "sth107-pending-over@example.com",
      });
      expect(over).toEqual({ outcome: "limit_exceeded", limit: "pending_owner" });
      expect(await countPending(ownerId)).toBe(MAX_PENDING_SHARES_PER_OWNER);
    });

    it("STH-102 N3: share.invite audit is in the same txn; audit failure rolls back the invite", async () => {
      await revokeOwnerShares(ownerId);
      const auditStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'STH-102 audit txn', 'rules')
           RETURNING id`,
          [ownerId],
        )
      ).rows[0]!.id;

      const ok = await shares.insert({
        ownerId,
        streamId: auditStream,
        inviteeEmail: "sth102-audit-ok@example.com",
        inviteAudit: { actorId: ownerId, ip: "127.0.0.1" },
      });
      expect(ok?.outcome).toBe("created");
      if (ok?.outcome !== "created") throw new Error("expected created");
      const { rows: audits } = await admin.query<{ action: string; owner_id: string }>(
        `SELECT action, owner_id::text AS owner_id
         FROM audit_log
         WHERE stream_id = $1 AND action = 'share.invite'`,
        [auditStream],
      );
      expect(audits).toEqual([{ action: "share.invite", owner_id: ownerId }]);

      const before = await admin.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM stream_shares
         WHERE stream_id = $1 AND invitee_email = 'sth102-audit-fail@example.com'`,
        [auditStream],
      );
      await expect(
        shares.insert({
          ownerId,
          streamId: auditStream,
          inviteeEmail: "sth102-audit-fail@example.com",
          inviteAudit: { actorId: ownerId, ip: "not-a-valid-inet" },
        }),
      ).rejects.toBeInstanceOf(InfrastructureError);
      const after = await admin.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM stream_shares
         WHERE stream_id = $1 AND invitee_email = 'sth102-audit-fail@example.com'`,
        [auditStream],
      );
      expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
      expect(after.rows[0]?.n).toBe("0");
    });

    it("concurrent invites at 9 live shares: exactly one succeeds, ends at 10", async () => {
      await revokeOwnerShares(ownerId);
      const raceStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'STH-107 race stream', 'rules')
           RETURNING id`,
          [ownerId],
        )
      ).rows[0]!.id;
      await seedLiveShares(raceStream, MAX_SHARES_PER_STREAM - 1, "sth107-race-pre");
      expect(await countLive(raceStream)).toBe(MAX_SHARES_PER_STREAM - 1);

      const racePool = createPool({ connectionString: appDatabaseUrl(), max: 24 });
      const raceShares = new PgShareRepository(racePool);
      try {
        const N = 20;
        const settled = await Promise.all(
          Array.from({ length: N }, (_, i) =>
            raceShares.insert({
              ownerId,
              streamId: raceStream,
              inviteeEmail: `sth107-race-${i}@example.com`,
            }),
          ),
        );
        expect(settled.every((r) => r !== null)).toBe(true);
        expect(settled.filter((r) => r?.outcome === "created")).toHaveLength(1);
        expect(
          settled.filter((r) => r?.outcome === "limit_exceeded" && r.limit === "per_stream"),
        ).toHaveLength(N - 1);
        expect(await countLive(raceStream)).toBe(MAX_SHARES_PER_STREAM);
      } finally {
        await racePool.end().catch(() => undefined);
      }
    });

    it("concurrent invites at 24 pending: exactly one succeeds, ends at 25", async () => {
      await revokeOwnerShares(ownerId);
      // Seed pending on other streams so the invite target is empty (avoids per-stream cap).
      const fillerStreams: string[] = [];
      for (let s = 0; s < 3; s += 1) {
        fillerStreams.push(
          (
            await admin.query<{ id: string }>(
              `INSERT INTO streams (owner_id, name, mode) VALUES ($1, $2, 'rules')
               RETURNING id`,
              [ownerId, `STH-107 race pending filler ${s}`],
            )
          ).rows[0]!.id,
        );
      }
      const target = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'STH-107 race pending target', 'rules')
           RETURNING id`,
          [ownerId],
        )
      ).rows[0]!.id;

      let seeded = 0;
      for (const sid of fillerStreams) {
        for (let i = 0; i < 10 && seeded < MAX_PENDING_SHARES_PER_OWNER - 1; i += 1) {
          await admin.query(
            `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status, expires_at)
             VALUES ($1, $2, $3, 'pending', now() + interval '7 days')`,
            [ownerId, sid, `sth107-race-pending-pre-${seeded}@example.com`],
          );
          seeded += 1;
        }
      }
      expect(seeded).toBe(MAX_PENDING_SHARES_PER_OWNER - 1);
      expect(await countPending(ownerId)).toBe(MAX_PENDING_SHARES_PER_OWNER - 1);
      expect(await countLive(target)).toBe(0);

      const racePool = createPool({ connectionString: appDatabaseUrl(), max: 24 });
      const raceShares = new PgShareRepository(racePool);
      try {
        const N = 20;
        const settled = await Promise.all(
          Array.from({ length: N }, (_, i) =>
            raceShares.insert({
              ownerId,
              streamId: target,
              inviteeEmail: `sth107-race-pending-${i}@example.com`,
            }),
          ),
        );
        expect(settled.every((r) => r !== null)).toBe(true);
        expect(settled.filter((r) => r?.outcome === "created")).toHaveLength(1);
        expect(
          settled.filter((r) => r?.outcome === "limit_exceeded" && r.limit === "pending_owner"),
        ).toHaveLength(N - 1);
        expect(await countPending(ownerId)).toBe(MAX_PENDING_SHARES_PER_OWNER);
      } finally {
        await racePool.end().catch(() => undefined);
      }
    });

    it("concurrent invites for different owners do not block each other", async () => {
      await revokeOwnerShares(ownerId);
      const otherOwner = (
        await admin.query<{ id: string }>(
          `INSERT INTO users (email, display_name) VALUES ('sth107-other-owner@example.com', 'Other')
           RETURNING id`,
        )
      ).rows[0]!.id;
      await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [otherOwner]);
      const ownerStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'STH-107 owner A', 'rules')
           RETURNING id`,
          [ownerId],
        )
      ).rows[0]!.id;
      const otherStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'STH-107 owner B', 'rules')
           RETURNING id`,
          [otherOwner],
        )
      ).rows[0]!.id;

      const racePool = createPool({ connectionString: appDatabaseUrl(), max: 8 });
      const raceShares = new PgShareRepository(racePool);
      try {
        const [a, b] = await Promise.all([
          raceShares.insert({
            ownerId,
            streamId: ownerStream,
            inviteeEmail: "sth107-owner-a-invite@example.com",
          }),
          raceShares.insert({
            ownerId: otherOwner,
            streamId: otherStream,
            inviteeEmail: "sth107-owner-b-invite@example.com",
          }),
        ]);
        expect(a?.outcome).toBe("created");
        expect(b?.outcome).toBe("created");
      } finally {
        await racePool.end().catch(() => undefined);
      }
    });
  });
});
