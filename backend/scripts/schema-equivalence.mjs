#!/usr/bin/env node
/**
 * CI: prove (legacy migrations up + stamp + migrate:up) ≡ (empty DB + drizzle migrate:up).
 *
 * After stamp, both paths run `migrate:up` so post-baseline migrations
 * (e.g. 0001 user_keys) apply on the legacy cutover path as well.
 *
 * Creates two temporary databases, applies each path, then:
 *   1. dumps schema-only (excluding pgboss + drizzle), normalizes, and diffs
 *   2. captures security catalog fingerprints (ACLs, policies, role attrs,
 *      proconfig, RLS flags) and diffs those too
 *
 * `drizzle/expected-catalog.json` fingerprints the **baseline only** (stamp
 * target). Post-baseline objects are ignored when checking it against head.
 *
 * Exit 1 on mismatch. Requires a privileged MIGRATE_DATABASE_URL that can
 * CREATE DATABASE.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  assertMigratorOwnership,
  captureCatalog,
  diffCatalogs,
  formatCatalogDiffs,
  EXPECTED_CATALOG_PATH,
} from "./catalog-fingerprint.mjs";

const backendRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const adminUrl = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!adminUrl) {
  console.error("Set MIGRATE_DATABASE_URL for schema-equivalence.");
  process.exit(1);
}
if (!process.env.SMS_APP_PASSWORD) {
  process.env.SMS_APP_PASSWORD = "sms_app";
}

const suffix = `${process.pid}_${Date.now()}`;
const legacyDb = `sms_eq_legacy_${suffix}`;
const drizzleDb = `sms_eq_drizzle_${suffix}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sms-schema-eq-"));

function dbUrl(name) {
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  return u.href;
}

function run(cmd, args, env = {}) {
  execFileSync(cmd, args, {
    cwd: backendRoot,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
}

function dumpNormalized(database, outFile) {
  const raw = execFileSync(
    "pg_dump",
    [
      "--schema-only",
      "--no-owner",
      "--no-privileges",
      "--no-comments",
      "--exclude-schema=pgboss",
      "--exclude-schema=drizzle",
      database,
    ],
    {
      env: {
        ...process.env,
        PGHOST: new URL(adminUrl).hostname || "127.0.0.1",
        PGPORT: new URL(adminUrl).port || "5432",
        PGUSER: decodeURIComponent(new URL(adminUrl).username || "sms"),
        PGPASSWORD: decodeURIComponent(new URL(adminUrl).password || ""),
      },
      encoding: "utf8",
    },
  );
  const normalized = execFileSync("node", ["scripts/schema-dump-normalize.mjs"], {
    cwd: backendRoot,
    input: raw,
    encoding: "utf8",
  });
  fs.writeFileSync(outFile, normalized);
}

async function main() {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${legacyDb}`);
    await admin.query(`DROP DATABASE IF EXISTS ${drizzleDb}`);
    await admin.query(`CREATE DATABASE ${legacyDb}`);
    await admin.query(`CREATE DATABASE ${drizzleDb}`);
    // Cluster-global role membership from a prior migrate:up must not poison
    // the legacy stamp baseline check (STH-113).
    await admin.query(`
      DO $do$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sms_audit_retention')
           AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sms_app') THEN
          REVOKE sms_audit_retention FROM sms_app;
        END IF;
      END
      $do$;
    `);
  } finally {
    await admin.end();
  }

  try {
    console.log("→ legacy migrations up + stamp");
    run("node", ["scripts/legacy-migrate.mjs", "up"], {
      MIGRATE_DATABASE_URL: dbUrl(legacyDb),
      DATABASE_URL: dbUrl(legacyDb),
    });
    // Ensure sms_app password exists for bootstrap (role may be new on empty cluster)
    const legacyAdmin = new pg.Client({ connectionString: dbUrl(legacyDb) });
    await legacyAdmin.connect();
    try {
      await legacyAdmin.query("BEGIN");
      await legacyAdmin.query("SELECT set_config('sms.eq_password', $1, true)", [
        process.env.SMS_APP_PASSWORD,
      ]);
      await legacyAdmin.query(`
        DO $pwd$
        BEGIN
          EXECUTE format(
            'ALTER ROLE sms_app PASSWORD %L',
            current_setting('sms.eq_password', true)
          );
        END
        $pwd$;
      `);
      await legacyAdmin.query("COMMIT");
    } catch (err) {
      await legacyAdmin.query("ROLLBACK").catch(() => undefined);
      // Role may already have a password; continue.
      console.warn("note: could not set sms_app password:", err.message);
    } finally {
      await legacyAdmin.end();
    }

    run("node", ["scripts/migrate.mjs", "stamp"], {
      MIGRATE_DATABASE_URL: dbUrl(legacyDb),
      DATABASE_URL: dbUrl(legacyDb),
      SMS_APP_PASSWORD: process.env.SMS_APP_PASSWORD,
    });
    // Apply post-baseline migrations (0001+) so legacy cutover matches head.
    console.log("→ legacy migrate:up (post-baseline)");
    run("node", ["scripts/migrate.mjs", "up"], {
      MIGRATE_DATABASE_URL: dbUrl(legacyDb),
      DATABASE_URL: dbUrl(legacyDb),
      SMS_APP_PASSWORD: process.env.SMS_APP_PASSWORD,
    });

    console.log("→ drizzle migrate:up (baseline + later)");
    run("node", ["scripts/migrate.mjs", "up"], {
      MIGRATE_DATABASE_URL: dbUrl(drizzleDb),
      DATABASE_URL: dbUrl(drizzleDb),
      SMS_APP_PASSWORD: process.env.SMS_APP_PASSWORD,
    });

    const legacyDump = path.join(tmp, "legacy.dump");
    const drizzleDump = path.join(tmp, "drizzle.dump");
    dumpNormalized(legacyDb, legacyDump);
    dumpNormalized(drizzleDb, drizzleDump);

    let failed = false;
    try {
      execFileSync("diff", ["-u", legacyDump, drizzleDump], { stdio: "inherit" });
      console.log("Schema dump equivalence OK.");
    } catch {
      console.error("Schema dumps differ (legacy+stamp+up vs drizzle migrate:up).");
      failed = true;
    }

    const legacyClient = new pg.Client({ connectionString: dbUrl(legacyDb) });
    const drizzleClient = new pg.Client({ connectionString: dbUrl(drizzleDb) });
    await legacyClient.connect();
    await drizzleClient.connect();
    try {
      for (const [label, c] of [
        ["legacy+stamp+up", legacyClient],
        ["drizzle-up", drizzleClient],
      ]) {
        const ownerDiffs = await assertMigratorOwnership(c);
        if (ownerDiffs.length > 0) {
          console.error(formatCatalogDiffs(ownerDiffs, `${label}: migrator ownership mismatch`));
          failed = true;
        }
      }

      const legacyCatalog = await captureCatalog(legacyClient);
      const drizzleCatalog = await captureCatalog(drizzleClient);
      const catalogDiffs = diffCatalogs(legacyCatalog, drizzleCatalog, {
        leftLabel: "legacy+stamp+up",
        rightLabel: "drizzle-up",
      });
      if (catalogDiffs.length > 0) {
        console.error(formatCatalogDiffs(catalogDiffs, "Catalog fingerprint differs"));
        failed = true;
      } else {
        console.log("Catalog equivalence OK (ACLs, policies, roles, proconfig, RLS, ownership).");
      }

      // expected-catalog.json is the baseline stamp fingerprint. Ignore
      // post-baseline objects (added by 0001+) when comparing to migrate:up head.
      const POST_BASELINE_RE =
        /\b(user_keys|owner_access_tokens|lookup_owner_access_token|membership_seq|last_membership_seq|stream_shares|share_status|share_list_incoming|shared_stream_list|share_respond|share_leave|claim_pending_shares|shared_stream_page|normalized_pattern|audit_log|audit_target_type|purge_audit_log|sms_audit_retention|target_type|target_id|user_agent|idx_audit_log_owner_at_id)\b/;
      if (process.env.SMS_UPDATE_EXPECTED_CATALOG === "1") {
        console.warn(
          "SMS_UPDATE_EXPECTED_CATALOG=1 ignored: expected-catalog.json must stay baseline-only. " +
            "Regenerate from a DB with only 0000_baseline applied.",
        );
      } else {
        const committed = JSON.parse(fs.readFileSync(EXPECTED_CATALOG_PATH, "utf8"));
        const expectedDiffs = diffCatalogs(committed, drizzleCatalog, {
          leftLabel: "expected-catalog.json",
          rightLabel: "drizzle-head",
        }).filter((d) => !POST_BASELINE_RE.test(d));
        if (expectedDiffs.length > 0) {
          console.error(
            formatCatalogDiffs(
              expectedDiffs,
              "Committed expected-catalog.json is stale vs baseline objects in migrate:up head",
            ),
          );
          failed = true;
        } else {
          console.log("expected-catalog.json matches drizzle baseline objects.");
        }
      }
    } finally {
      await legacyClient.end();
      await drizzleClient.end();
    }

    if (failed) process.exitCode = 1;
  } finally {
    const cleanup = new pg.Client({ connectionString: adminUrl });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS ${legacyDb}`);
      await cleanup.query(`DROP DATABASE IF EXISTS ${drizzleDb}`);
    } finally {
      await cleanup.end();
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
