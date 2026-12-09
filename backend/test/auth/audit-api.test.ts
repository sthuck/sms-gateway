import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import { MemoryQueuePublisher } from "../application/fakes/memory-ports.js";
import {
  appDatabaseUrl,
  canConnect,
  createAdminPool,
  createAppPool,
  migrateDatabaseUrl,
  resetSchema,
  runMigrations,
} from "../helpers/pg.js";
import { startMockOidc, type MockOidc } from "../helpers/mock-oidc.js";

const migratorOk = await canConnect(migrateDatabaseUrl());
if (!migratorOk && process.env.CI === "true") {
  throw new Error(`Postgres migrator unreachable at ${migrateDatabaseUrl()}`);
}

const SESSION_SECRET = "test-only-session-secret-32chars!!";

function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | undefined {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  for (const c of cookies) {
    const part = String(c).split(";")[0] ?? "";
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return undefined;
}

describe.skipIf(!migratorOk)("GET /v1/audit (STH-30)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let sessionCookie: string;
  let csrfCookie: string;
  let patSecret: string;

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-audit",
        email: "audit-owner@example.com",
        name: "Audit Owner",
        amr: ["pwd", "otp"],
      },
    });

    const env = {
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "silent",
      DATABASE_URL: appDatabaseUrl(),
      OIDC_ISSUER_URL: mock.issuer,
      OIDC_CLIENT_ID: "sms-gateway-test",
      OIDC_CLIENT_SECRET: "dev-only-test-client-secret",
      OIDC_REDIRECT_URI: "http://127.0.0.1:8080/v1/auth/callback",
      OIDC_AUDIENCE: "sms-gateway-test",
      SESSION_SECRET,
      REQUIRE_MFA: "true",
      MFA_CLAIMS_MISSING: "deny",
      OIDC_ALLOW_INSECURE: "true",
      PUBLIC_BASE_URL: "http://127.0.0.1:8080/",
      CORS_ALLOWED_ORIGINS: "http://127.0.0.1:8080",
      ENCRYPTION_ENABLED: "false",
    };

    const config = loadConfig(env);
    const jwtVerifier = createJwtVerifier(config.oidc!, mock.jwksUri);

    app = await buildApp(config, {
      pool: appPool,
      queuePublisher: new MemoryQueuePublisher(),
      auth: {
        config: config.oidc,
        jwtVerifier,
        skipDiscovery: false,
      },
    });
    await app.ready();

    const login = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const oauthCookie = cookieValue(login, "sms_oauth")!;
    const idpRes = await fetch(login.headers.location!, { redirect: "manual" });
    const callbackUrl = new URL(idpRes.headers.get("location")!);
    const cb = await app.inject({
      method: "GET",
      url: `${callbackUrl.pathname}${callbackUrl.search}`,
      cookies: { sms_oauth: oauthCookie },
    });
    sessionCookie = cookieValue(cb, "sms_session")!;
    csrfCookie = cookieValue(cb, "sms_csrf")!;

    const created = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      cookies: { sms_session: sessionCookie, sms_csrf: csrfCookie },
      headers: { origin: "http://127.0.0.1:8080", "x-csrf-token": csrfCookie },
      payload: { name: "audit-test" },
    });
    expect(created.statusCode).toBe(201);
    patSecret = created.json().token as string;
  });

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await appPool?.end();
    await admin?.end();
  });

  it("lists entries for the owner; PAT gets 403; bad filters are 400", async () => {
    const ok = await app.inject({
      method: "GET",
      url: "/v1/audit?limit=50",
      cookies: { sms_session: sessionCookie },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as {
      entries: Array<{
        action: string;
        actor_type: string;
        target_type: string | null;
        target_id: string | null;
        metadata: Record<string, unknown>;
      }>;
      next_cursor: string | null;
    };
    expect(body.entries.some((e) => e.action === "owner.login")).toBe(true);
    expect(body.entries.some((e) => e.action === "token.create")).toBe(true);
    const tokenCreate = body.entries.find((e) => e.action === "token.create")!;
    expect(tokenCreate.actor_type).toBe("owner_session");
    expect(tokenCreate.target_type).toBe("owner_access_token");
    expect(tokenCreate.target_id).toBeTruthy();

    const patDenied = await app.inject({
      method: "GET",
      url: "/v1/audit",
      headers: { authorization: `Bearer ${patSecret}` },
    });
    expect(patDenied.statusCode).toBe(403);

    const bad = await app.inject({
      method: "GET",
      url: "/v1/audit?actor_type=agent",
      cookies: { sms_session: sessionCookie },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe("invalid_request");
    expect(bad.json().errors?.[0]?.path).toBe("actor_type");
  });

  it("rejects bad stream_id with 400 field error", async () => {
    const bad = await app.inject({
      method: "GET",
      url: "/v1/audit?stream_id=not-a-uuid",
      cookies: { sms_session: sessionCookie },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors?.[0]?.path).toBe("stream_id");

    const badExport = await app.inject({
      method: "GET",
      url: "/v1/audit/export?stream_id=not-a-uuid",
      cookies: { sms_session: sessionCookie },
    });
    expect(badExport.statusCode).toBe(400);
    expect(badExport.json().errors?.[0]?.path).toBe("stream_id");
  });

  it("nulls grantee ip/user_agent on list and export; keeps owner_session hints", async () => {
    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      cookies: { sms_session: sessionCookie },
    });
    expect(me.statusCode).toBe(200);
    const ownerId = me.json().id as string;
    const granteeId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const streamId = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode, rules_json, version)
         VALUES ($1, 'audit-privacy', 'rules', '[]'::jsonb, 1)
         RETURNING id`,
        [ownerId],
      )
    ).rows[0]!.id;

    await admin.query(
      `INSERT INTO audit_log (
         owner_id, actor_type, actor_id, action, stream_id, ip, user_agent, target_type, target_id
       ) VALUES
         ($1, 'grantee', $2, 'share.read', $3, '203.0.113.9', 'GranteeUA', 'stream_share', $2),
         ($1, 'owner_session', $1, 'share.invite', $3, '198.51.100.1', 'OwnerUA', 'stream_share', $2)`,
      [ownerId, granteeId, streamId],
    );

    const listed = await app.inject({
      method: "GET",
      url: `/v1/audit?stream_id=${streamId}&limit=50`,
      cookies: { sms_session: sessionCookie },
    });
    expect(listed.statusCode).toBe(200);
    const entries = listed.json().entries as Array<{
      action: string;
      actor_type: string;
      ip: string | null;
      user_agent: string | null;
      target_type: string | null;
      target_id: string | null;
    }>;
    const grantee = entries.find((e) => e.actor_type === "grantee")!;
    expect(grantee.ip).toBeNull();
    expect(grantee.user_agent).toBeNull();
    expect(grantee.target_type).toBe("stream_share");
    const invite = entries.find((e) => e.action === "share.invite")!;
    expect(invite.ip).toBe("198.51.100.1");
    expect(invite.user_agent).toBe("OwnerUA");

    const exported = await app.inject({
      method: "GET",
      url: `/v1/audit/export?format=json&stream_id=${streamId}`,
      cookies: { sms_session: sessionCookie },
    });
    expect(exported.statusCode).toBe(200);
    const lines = exported.body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { actor_type: string; ip: string | null });
    expect(lines.find((l) => l.actor_type === "grantee")?.ip).toBeNull();
    expect(lines.find((l) => l.actor_type === "owner_session")?.ip).toBe("198.51.100.1");
  });

  it("owner A never sees owner B audit rows (list, stream_id, cursor, export)", async () => {
    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      cookies: { sms_session: sessionCookie },
    });
    const ownerA = me.json().id as string;
    const ownerB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const secretAction = "owner.login";
    const secretUa = "OwnerB-UA-isolation";

    await admin.query(`INSERT INTO users (id, owner_id, email) VALUES ($1, $1, 'b@example.com')`, [
      ownerB,
    ]);
    const streamB = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode, rules_json, version)
         VALUES ($1, 'b-secret', 'rules', '[]'::jsonb, 1)
         RETURNING id`,
        [ownerB],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO audit_log (owner_id, actor_type, actor_id, action, stream_id, ip, user_agent)
       VALUES ($1, 'owner_session', $1, $2, $3, '192.0.2.1', $4)`,
      [ownerB, secretAction, streamB, secretUa],
    );

    const listed = await app.inject({
      method: "GET",
      url: "/v1/audit?limit=200",
      cookies: { sms_session: sessionCookie },
    });
    expect(listed.statusCode).toBe(200);
    const entries = listed.json().entries as Array<{
      actor_id: string;
      stream_id: string | null;
      user_agent: string | null;
    }>;
    expect(entries.some((e) => e.stream_id === streamB)).toBe(false);
    expect(JSON.stringify(entries)).not.toContain(secretUa);
    expect(JSON.stringify(entries)).not.toContain(streamB);
    expect(JSON.stringify(entries)).not.toContain(ownerB);

    const byStream = await app.inject({
      method: "GET",
      url: `/v1/audit?stream_id=${streamB}`,
      cookies: { sms_session: sessionCookie },
    });
    expect(byStream.statusCode).toBe(200);
    expect((byStream.json().entries as unknown[]).length).toBe(0);

    const tamperedCursor = Buffer.from(
      JSON.stringify({ t: Date.now() * 1000, id: ownerB }),
      "utf8",
    ).toString("base64url");
    const byCursor = await app.inject({
      method: "GET",
      url: `/v1/audit?cursor=${tamperedCursor}`,
      cookies: { sms_session: sessionCookie },
    });
    // Valid-shaped cursor still cannot surface B's rows under A's RLS.
    expect([200, 400]).toContain(byCursor.statusCode);
    if (byCursor.statusCode === 200) {
      expect(JSON.stringify(byCursor.json())).not.toContain(secretUa);
      expect(JSON.stringify(byCursor.json())).not.toContain(streamB);
    }

    const exported = await app.inject({
      method: "GET",
      url: `/v1/audit/export?format=json&stream_id=${streamB}`,
      cookies: { sms_session: sessionCookie },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.body.trim()).toBe("");
    void ownerA;
  });

  it("PAT message read writes exactly one row; probe does not; CSV neutralizes UA; no CF secrets", async () => {
    const before = await app.inject({
      method: "GET",
      url: "/v1/audit?action=message.read",
      cookies: { sms_session: sessionCookie },
    });
    const beforeCount = (before.json().entries as unknown[]).length;

    const read = await app.inject({
      method: "GET",
      url: "/v1/messages?limit=5",
      headers: {
        authorization: `Bearer ${patSecret}`,
        "user-agent": "=EvilUA",
        "cf-access-jwt-assertion": "should-never-appear",
        "cf-access-client-secret": "should-never-appear",
      },
    });
    expect(read.statusCode).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: "/v1/audit?action=message.read",
      cookies: { sms_session: sessionCookie },
    });
    expect((after.json().entries as unknown[]).length).toBe(beforeCount + 1);
    const row = (after.json().entries as Array<Record<string, unknown>>)[0]!;
    expect(row.actor_type).toBe("pat");
    expect(row.message_count).toBe((read.json().messages as unknown[]).length);
    expect(JSON.stringify(row)).not.toContain("should-never-appear");
    expect(JSON.stringify(row)).not.toContain(patSecret);

    const probe = await app.inject({
      method: "GET",
      url: "/v1/streams?limit=1",
      headers: { authorization: `Bearer ${patSecret}` },
    });
    expect(probe.statusCode).toBe(200);
    const afterProbe = await app.inject({
      method: "GET",
      url: "/v1/audit?action=message.read",
      cookies: { sms_session: sessionCookie },
    });
    expect((afterProbe.json().entries as unknown[]).length).toBe(beforeCount + 1);

    const exported = await app.inject({
      method: "GET",
      url: "/v1/audit/export?format=csv&action=message.read",
      cookies: { sms_session: sessionCookie },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["x-audit-export-max-rows"]).toBe("50000");
    expect(exported.headers["x-audit-export-truncated"]).toBe("false");
    expect(exported.body).toContain("'=EvilUA");
    expect(exported.body).not.toContain("should-never-appear");
  });
});
