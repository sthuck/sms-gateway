import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { ListStreamMessages } from "../../src/application/use-cases/index.js";
import { IdentityBodyCodec } from "../../src/adapters/body-codec/index.js";
import { PgShareReadRateLimiter } from "../../src/adapters/db-postgres/pg-share-read-rate-limiter.js";
import { PgShareRepository } from "../../src/adapters/db-postgres/share-repository.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import { MemoryQueuePublisher } from "../application/fakes/memory-ports.js";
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

const TOTAL = 210;
const LIMITS = [100, 101, 200] as const;

describe.skipIf(!migratorOk)("shared stream paging limits (STH-103)", () => {
  let admin: Pool;
  let appPool: Pool;
  let listMessages: ListStreamMessages;
  let ownerId: string;
  let granteeId: string;
  let streamId: string;
  let allMessageIds: string[];

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();

    ownerId = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, display_name) VALUES ('owner-sth103@example.com', 'Owner')
         RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [ownerId]);

    granteeId = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, display_name) VALUES ('grantee-sth103@example.com', 'Grantee')
         RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [granteeId]);

    const deviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, status) VALUES ($1, 'Phone', 'active')
         RETURNING id`,
        [ownerId],
      )
    ).rows[0]!.id;

    streamId = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Paging', 'rules')
         RETURNING id`,
        [ownerId],
      )
    ).rows[0]!.id;

    allMessageIds = [];
    for (let i = 0; i < TOTAL; i += 1) {
      const receivedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i));
      const msgId = (
        await admin.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, direction
           ) VALUES (
             $1, $2, $3, '+1555', decode('aa', 'hex'), $4, 'inbound'
           ) RETURNING id`,
          [ownerId, deviceId, `sth103-${i}`, receivedAt.toISOString()],
        )
      ).rows[0]!.id;
      allMessageIds.push(msgId);
    }

    await admin.query(`UPDATE streams SET last_membership_seq = $2 WHERE id = $1`, [
      streamId,
      TOTAL,
    ]);
    const membershipValues: string[] = [];
    const membershipParams: unknown[] = [streamId, ownerId];
    for (let i = 0; i < TOTAL; i += 1) {
      const msgParam = membershipParams.length + 1;
      membershipParams.push(allMessageIds[i]);
      const seqParam = membershipParams.length + 1;
      membershipParams.push(i + 1);
      membershipValues.push(`($1, $${msgParam}, $2, 'rule', 1, $${seqParam})`);
    }
    await admin.query(
      `INSERT INTO stream_membership (
         stream_id, message_id, owner_id, matched_by, stream_version, membership_seq
       ) VALUES ${membershipValues.join(",\n")}`,
      membershipParams,
    );

    await admin.query(
      `INSERT INTO stream_shares (
         owner_id, stream_id, invitee_email, grantee_id, status, accepted_at
       ) VALUES ($1, $2, 'grantee-sth103@example.com', $3, 'active', now())`,
      [ownerId, streamId, granteeId],
    );

    const queue = new MemoryQueuePublisher();
    listMessages = new ListStreamMessages({
      streams: new PgStreamRepository(appPool, queue),
      shares: new PgShareRepository(appPool),
      bodyCodec: new IdentityBodyCodec(),
      shareReadRateLimiter: new PgShareReadRateLimiter(appPool, 10_000, 60),
    });
  }, 180_000);

  afterAll(async () => {
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  async function collectBrowse(limit: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pageIndex = 0;
    for (;;) {
      const page = await listMessages.execute({
        ownerId: granteeId,
        streamId,
        limit,
        order: "received_at",
        ...(cursor !== undefined ? { cursor } : {}),
      });
      expect(page.shared).toBe(true);
      expect(page.order).toBe("received_at");
      if (pageIndex === 0) {
        expect(page.messages).toHaveLength(limit);
        expect(page.nextCursor).toBeTruthy();
      }
      for (const msg of page.messages) {
        seen.push(msg.id);
      }
      if (!page.nextCursor) break;
      expect(page.messages).toHaveLength(limit);
      cursor = page.nextCursor;
      pageIndex += 1;
      expect(pageIndex).toBeLessThan(20);
    }
    return seen;
  }

  async function collectResume(limit: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pageIndex = 0;
    for (;;) {
      const page = await listMessages.execute({
        ownerId: granteeId,
        streamId,
        limit,
        order: "sequence",
        ...(cursor !== undefined ? { cursor } : {}),
      });
      expect(page.shared).toBe(true);
      expect(page.order).toBe("sequence");
      expect(page.nextCursor).toBeTruthy();
      if (page.messages.length === 0) break;
      if (pageIndex === 0 || page.messages.length === limit) {
        if (seen.length + page.messages.length < TOTAL) {
          expect(page.messages).toHaveLength(limit);
        }
      }
      if (pageIndex === 0) {
        expect(page.messages).toHaveLength(limit);
      }
      for (const msg of page.messages) {
        seen.push(msg.id);
      }
      if (page.messages.length < limit) break;
      cursor = page.nextCursor!;
      pageIndex += 1;
      expect(pageIndex).toBeLessThan(20);
    }
    return seen;
  }

  for (const limit of LIMITS) {
    it(`order=received_at limit=${limit} pages without gaps or duplicates`, async () => {
      const seen = await collectBrowse(limit);
      expect(seen).toHaveLength(TOTAL);
      expect(new Set(seen).size).toBe(TOTAL);
      expect(seen.sort()).toEqual([...allMessageIds].sort());
    });

    it(`order=sequence limit=${limit} pages without gaps or duplicates`, async () => {
      const seen = await collectResume(limit);
      expect(seen).toHaveLength(TOTAL);
      expect(new Set(seen).size).toBe(TOTAL);
      expect(seen).toEqual(allMessageIds);
    });
  }

  it("SQL clamp allows 201 probe rows (limit+1 for contract max 200)", async () => {
    const { rows } = await appPool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.shared_stream_page(
         $1::uuid, $2::uuid, 201::int, 'sequence',
         NULL::bigint, NULL::uuid, 0::bigint, NULL::inet
       )`,
      [granteeId, streamId],
    );
    expect(Number(rows[0]!.n)).toBe(201);
  });
});
