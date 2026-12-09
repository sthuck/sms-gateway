import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { PgShareRepository } from "../../src/adapters/db-postgres/share-repository.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
import {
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

  async function insertShare(opts: {
    status?: "pending" | "active" | "declined" | "revoked";
    granteeId?: string | null;
    inviteeEmail?: string;
    expiresAt?: Date;
    streamId?: string;
  }): Promise<string> {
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
        opts.streamId ?? streamId,
        (
          opts.inviteeEmail ?? `invite-${Math.random().toString(16).slice(2)}@example.com`
        ).toLowerCase(),
        opts.granteeId === undefined ? granteeId : opts.granteeId,
        opts.status ?? "active",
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

  it("share_list_incoming omits expired pending invites", async () => {
    const shareId = await insertShare({
      status: "pending",
      granteeId,
      expiresAt: new Date(Date.now() - 60_000),
    });
    const incoming = await shares.listIncoming({ viewerId: granteeId });
    expect(incoming.some((s) => s.shareId === shareId)).toBe(false);
  });

  it("shared_stream_list returns only active shares for the viewer", async () => {
    const activeId = await insertShare({ status: "active", granteeId });
    await insertShare({ status: "pending", granteeId });
    await insertShare({ status: "revoked", granteeId });

    const list = await shares.listSharedStreams(granteeId);
    expect(list.some((s) => s.shareId === activeId)).toBe(true);
    expect(list.every((s) => s.streamId === streamId || s.streamId === otherStreamId)).toBe(true);

    const strangerList = await shares.listSharedStreams(strangerId);
    expect(strangerList.some((s) => s.shareId === activeId)).toBe(false);
  });

  it("share_respond refuses non-grantee, non-pending, and expired", async () => {
    const pendingId = await insertShare({ status: "pending", granteeId });
    const expiredId = await insertShare({
      status: "pending",
      granteeId,
      expiresAt: new Date(Date.now() - 1000),
    });
    const activeId = await insertShare({ status: "active", granteeId });

    await expect(
      shares.respond({ viewerId: strangerId, shareId: pendingId, accept: true }),
    ).resolves.toBeNull();
    await expect(
      shares.respond({ viewerId: granteeId, shareId: expiredId, accept: true }),
    ).resolves.toBeNull();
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
    const pendingId = await insertShare({ status: "pending", granteeId });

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
    await insertShare({ status: "active", granteeId });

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
    const created = await shares.insert({
      ownerId,
      streamId,
      inviteeEmail: "Owner.Invite@Example.com",
      granteeId,
    });
    expect(created?.inviteeEmail).toBe("owner.invite@example.com");
    expect(created?.status).toBe("pending");

    const listed = await shares.listByStream(ownerId, streamId);
    expect(listed?.some((s) => s.id === created!.id)).toBe(true);

    const revoked = await shares.revoke(ownerId, streamId, created!.id);
    expect(revoked).toBe("revoked");
    expect(await shares.revoke(ownerId, streamId, created!.id)).toBe("already_ended");
  });
});
