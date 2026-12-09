import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import { AesGcmBodyCodec, DekCache } from "../../src/adapters/body-codec/index.js";
import { MemoryKeyWrapper } from "../../src/adapters/key-wrapper/index.js";
import { PgUserKeyRepository } from "../../src/adapters/db-postgres/user-key-repository.js";
import { MAX_AI_OPTOUTS_PER_OWNER } from "../../src/domain/ai/index.js";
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
import {
  expectAuthProblem,
  expectOpenApiResponse,
  loadUserApi,
  type OpenApiDoc,
} from "../helpers/openapi.js";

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

describe.skipIf(!migratorOk)("AI sender opt-outs API (STH-29)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let userApi: OpenApiDoc;
  let aliceSession: string;
  let aliceCsrf: string;
  let aliceId: string;
  let bobBearer: string;
  let alicePat: string;

  beforeAll(async () => {
    userApi = await loadUserApi();
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-alice-optout",
        email: "alice-optout@example.com",
        name: "Alice",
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
      AUTO_LINK_BY_EMAIL: "false",
    };

    const config = loadConfig(env);
    const jwtVerifier = createJwtVerifier(config.oidc!, mock.jwksUri);
    const bodyCodec = new AesGcmBodyCodec({
      keyWrapper: new MemoryKeyWrapper(),
      userKeys: new PgUserKeyRepository(appPool),
      cache: new DekCache({ ttlMs: 300_000, maxEntries: 100 }),
    });

    app = await buildApp(config, {
      pool: appPool,
      queuePublisher: new MemoryQueuePublisher(),
      bodyCodec,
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
    const callbackPath = idpRes.headers.get("location")!.replace("http://127.0.0.1:8080", "");
    const callback = await app.inject({
      method: "GET",
      url: callbackPath,
      cookies: { sms_oauth: oauthCookie },
    });
    aliceSession = cookieValue(callback, "sms_session")!;
    aliceCsrf = cookieValue(callback, "sms_csrf")!;

    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      cookies: { sms_session: aliceSession },
    });
    aliceId = (me.json() as { id: string }).id;

    const bobId = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, mfa_enrolled) VALUES ('bob-optout@example.com', true) RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [bobId]);
    await admin.query(`INSERT INTO user_identities (owner_id, issuer, sub) VALUES ($1, $2, $3)`, [
      bobId,
      mock.issuer,
      "sub-bob-optout",
    ]);
    bobBearer = await mock.signToken({
      sub: "sub-bob-optout",
      email: "bob-optout@example.com",
      amr: ["pwd", "otp"],
    });

    const patRes = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: {
        cookie: `sms_session=${aliceSession}; sms_csrf=${aliceCsrf}`,
        "x-csrf-token": aliceCsrf,
        origin: "http://127.0.0.1:8080",
        "content-type": "application/json",
      },
      payload: { name: "optout-test-pat" },
    });
    expect(patRes.statusCode).toBe(201);
    alicePat = (patRes.json() as { token: string }).token;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  function sessionHeaders(): Record<string, string> {
    return {
      cookie: `sms_session=${aliceSession}; sms_csrf=${aliceCsrf}`,
      "x-csrf-token": aliceCsrf,
      origin: "http://127.0.0.1:8080",
    };
  }

  it("creates, lists, and deletes opt-outs; duplicate → 409; foreign id → 404", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/ai-optouts",
      headers: { ...sessionHeaders(), "content-type": "application/json" },
      payload: { pattern: "Bank*" },
    });
    expectOpenApiResponse(userApi, "/v1/ai-optouts", "post", created, {
      status: 201,
      contentType: "application/json",
    });
    const body = created.json() as { id: string; pattern: string; normalized: string };
    expect(body.pattern).toBe("Bank*");
    expect(body.normalized).toBe("bank*");

    const dup = await app.inject({
      method: "POST",
      url: "/v1/ai-optouts",
      headers: { ...sessionHeaders(), "content-type": "application/json" },
      payload: { pattern: "bank*" },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts", "post", dup, 409);
    expect((dup.json() as { code: string; errors?: Array<{ path: string }> }).code).toBe(
      "conflict",
    );
    expect((dup.json() as { errors?: Array<{ path: string }> }).errors?.[0]?.path).toBe("pattern");

    const listed = await app.inject({
      method: "GET",
      url: "/v1/ai-optouts",
      headers: sessionHeaders(),
    });
    expectOpenApiResponse(userApi, "/v1/ai-optouts", "get", listed, {
      status: 200,
      contentType: "application/json",
    });
    expect((listed.json() as { optouts: unknown[] }).optouts.length).toBeGreaterThanOrEqual(1);

    const bobSees = await app.inject({
      method: "GET",
      url: "/v1/ai-optouts",
      headers: { authorization: `Bearer ${bobBearer}` },
    });
    expect(bobSees.statusCode).toBe(200);
    expect((bobSees.json() as { optouts: unknown[] }).optouts).toEqual([]);

    const foreignDelete = await app.inject({
      method: "DELETE",
      url: `/v1/ai-optouts/${body.id}`,
      headers: { authorization: `Bearer ${bobBearer}` },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts/{id}", "delete", foreignDelete, 404);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/ai-optouts/${body.id}`,
      headers: sessionHeaders(),
    });
    expect(deleted.statusCode).toBe(204);

    const missing = await app.inject({
      method: "DELETE",
      url: `/v1/ai-optouts/${body.id}`,
      headers: sessionHeaders(),
    });
    expectAuthProblem(userApi, "/v1/ai-optouts/{id}", "delete", missing, 404);
  });

  it("rejects bad pattern with errors[{path}] and PATs with 403", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/v1/ai-optouts",
      headers: { ...sessionHeaders(), "content-type": "application/json" },
      payload: { pattern: "*" },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts", "post", bad, 400);
    expect((bad.json() as { errors: Array<{ path: string }> }).errors[0]?.path).toBe("pattern");

    const patList = await app.inject({
      method: "GET",
      url: "/v1/ai-optouts",
      headers: { authorization: `Bearer ${alicePat}` },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts", "get", patList, 403);

    const patPost = await app.inject({
      method: "POST",
      url: "/v1/ai-optouts",
      headers: {
        authorization: `Bearer ${alicePat}`,
        "content-type": "application/json",
      },
      payload: { pattern: "PatBlocked*" },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts", "post", patPost, 403);

    const patDelete = await app.inject({
      method: "DELETE",
      url: "/v1/ai-optouts/11111111-1111-4111-8111-111111111111",
      headers: { authorization: `Bearer ${alicePat}` },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts/{id}", "delete", patDelete, 403);
  });

  it("enforces per-owner max with ai_optout_limit (max and max+1)", async () => {
    await admin.query(`DELETE FROM sender_ai_optout WHERE owner_id = $1`, [aliceId]);

    for (let i = 0; i < MAX_AI_OPTOUTS_PER_OWNER; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/ai-optouts",
        headers: { ...sessionHeaders(), "content-type": "application/json" },
        payload: { pattern: `Sender${i}` },
      });
      expect(res.statusCode).toBe(201);
    }

    const over = await app.inject({
      method: "POST",
      url: "/v1/ai-optouts",
      headers: { ...sessionHeaders(), "content-type": "application/json" },
      payload: { pattern: "SenderOverflow" },
    });
    expectAuthProblem(userApi, "/v1/ai-optouts", "post", over, 400);
    expect((over.json() as { code: string }).code).toBe("ai_optout_limit");
  });
});
