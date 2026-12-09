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
