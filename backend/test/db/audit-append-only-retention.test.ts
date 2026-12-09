import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { AUDIT_RETENTION_DAYS_MIN } from "../../src/domain/audit/index.js";
import { purgeAuditLogBatch } from "../../src/adapters/db-postgres/audit-repository.js";
import { runAuditRetention } from "../../src/adapters/queue-pgboss/handlers/audit-retention.js";
import { createLogger } from "../../src/logger.js";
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

const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe.skipIf(!migratorOk)("audit_log append-only + retention (STH-30)", () => {
  let admin: Pool;
  let app: Pool;

  beforeAll(async () => {
    admin = createAdminPool();
    app = createAppPool();
  });

  afterAll(async () => {
    await app.end();
    await admin.end();
  });

  beforeEach(async () => {
    await resetSchema(admin);
    await runMigrations("up");
    await admin.query(
      `INSERT INTO users (id, owner_id, email) VALUES ($1, $1, 'audit@example.com')`,
      [OWNER],
    );
  });

  it("sms_app cannot UPDATE or DELETE audit rows", async () => {
    await withOwner(app, OWNER, async (client) => {
      await client.query(
        `INSERT INTO audit_log (owner_id, actor_type, actor_id, action)
         VALUES (app.current_owner_id(), 'owner_session', $1, 'token.create')`,
        [OWNER],
      );
    });

    await expect(
      withOwner(app, OWNER, async (client) => {
        await client.query(`UPDATE audit_log SET action = 'tampered'`);
      }),
    ).rejects.toThrow(/permission denied|must be owner/i);

    await expect(
      withOwner(app, OWNER, async (client) => {
        await client.query(`DELETE FROM audit_log`);
      }),
    ).rejects.toThrow(/permission denied|must be owner/i);

    const { rows } = await admin.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM audit_log WHERE owner_id = $1`,
      [OWNER],
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("purge removes only rows older than cutoff; floor is enforced; direct DELETE still denied", async () => {
    const oldAt = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    const recentAt = new Date();

    await admin.query(
      `INSERT INTO audit_log (owner_id, actor_type, actor_id, action, at)
       VALUES
         ($1, 'owner_session', $1, 'owner.login', $2),
         ($1, 'owner_session', $1, 'token.create', $3)`,
      [OWNER, oldAt, recentAt],
    );

    // Config below floor is clamped inside runAuditRetention.
    const log = createLogger("silent");
    const result = await runAuditRetention({
      pool: app,
      log,
      retentionDays: 1, // below floor → clamped to AUDIT_RETENTION_DAYS_MIN
      now: () => new Date(),
    });
    expect(result.retentionDays).toBe(AUDIT_RETENTION_DAYS_MIN);

    // With floor 30 and rows at 400 days / now, both may be kept if we only
    // ran with clamped 30 and old is 400 days — old should be purged.
    const after = await admin.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE owner_id = $1 ORDER BY at ASC`,
      [OWNER],
    );
    expect(after.rows.map((r) => r.action)).toEqual(["token.create"]);

    // Direct DELETE by app role still denied after purge path.
    await expect(
      withOwner(app, OWNER, async (client) => {
        await client.query(`DELETE FROM audit_log`);
      }),
    ).rejects.toThrow(/permission denied|must be owner/i);

    // SECURITY DEFINER batch helper works for an explicit cutoff.
    const deleted = await purgeAuditLogBatch(app, new Date(Date.now() + 60_000), 10);
    expect(deleted).toBeGreaterThanOrEqual(1);
  });
});
