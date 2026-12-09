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

describe.skipIf(!migratorOk)("audit_log append-only + retention (STH-30 / STH-113)", () => {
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

  it("sms_app cannot EXECUTE purge_audit_log without SET ROLE", async () => {
    await expect(
      app.query(`SELECT app.purge_audit_log($1::timestamptz, 10)`, [
        new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
      ]),
    ).rejects.toThrow(/permission denied/i);
  });

  it("retention role rejects cutoffs newer than the 30-day floor", async () => {
    async function expectFloorReject(cutoff: Date): Promise<void> {
      try {
        await purgeAuditLogBatch(app, cutoff, 10);
        expect.unreachable("expected purge to reject cutoff inside the floor");
      } catch (err) {
        const parts = [err];
        if (err && typeof err === "object" && "cause" in err) {
          parts.push((err as { cause: unknown }).cause);
        }
        const text = parts.map((p) => (p instanceof Error ? p.message : String(p))).join(" ");
        expect(text).toMatch(/30 days|invalid_parameter_value|cutoff/i);
      }
    }

    await expectFloorReject(new Date(Date.now() + 60_000));
    await expectFloorReject(new Date(Date.now() - 10 * 24 * 60 * 60 * 1000));
  });

  it("valid cutoff purges old rows, keeps recent; direct DELETE still denied", async () => {
    const oldAt = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    const recentAt = new Date();

    await admin.query(
      `INSERT INTO audit_log (owner_id, actor_type, actor_id, action, at)
       VALUES
         ($1, 'owner_session', $1, 'owner.login', $2),
         ($1, 'owner_session', $1, 'token.create', $3)`,
      [OWNER, oldAt, recentAt],
    );

    const log = createLogger("silent");
    const result = await runAuditRetention({
      pool: app,
      log,
      retentionDays: 1, // below floor → clamped to AUDIT_RETENTION_DAYS_MIN
      now: () => new Date(),
    });
    expect(result.retentionDays).toBe(AUDIT_RETENTION_DAYS_MIN);

    const after = await admin.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE owner_id = $1 ORDER BY at ASC`,
      [OWNER],
    );
    expect(after.rows.map((r) => r.action)).toEqual(["token.create"]);

    await expect(
      withOwner(app, OWNER, async (client) => {
        await client.query(`DELETE FROM audit_log`);
      }),
    ).rejects.toThrow(/permission denied|must be owner/i);

    // Explicit valid cutoff (older than floor) via SET ROLE helper.
    const veryOld = new Date(Date.now() - 500 * 24 * 60 * 60 * 1000);
    await admin.query(
      `INSERT INTO audit_log (owner_id, actor_type, actor_id, action, at)
       VALUES ($1, 'owner_session', $1, 'owner.login', $2)`,
      [OWNER, veryOld],
    );
    const deleted = await purgeAuditLogBatch(
      app,
      new Date(Date.now() - AUDIT_RETENTION_DAYS_MIN * 24 * 60 * 60 * 1000),
      10,
    );
    expect(deleted).toBeGreaterThanOrEqual(1);
    const kept = await admin.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE owner_id = $1 ORDER BY at ASC`,
      [OWNER],
    );
    expect(kept.rows.map((r) => r.action)).toEqual(["token.create"]);
  });
});
