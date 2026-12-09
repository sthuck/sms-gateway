import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { PgBoss } from "pg-boss";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import { IdentityBodyCodec } from "../../src/adapters/body-codec/index.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
import {
  createMessageCreatedHandler,
  ensureQueues,
  PgBossQueuePublisher,
  registerOwnerHandler,
  startBoss,
} from "../../src/adapters/queue-pgboss/index.js";
import { ClassifyMessage } from "../../src/application/use-cases/classify-message.js";
import { PrepareForClassifier } from "../../src/application/use-cases/prepare-for-classifier.js";
import { PgSenderAiOptoutRepository } from "../../src/adapters/db-postgres/sender-ai-optout-repository.js";
import { formatPhoneSender } from "../../src/adapters/phone/index.js";
import { AI_OPTOUT_DEFAULT_PHONE_REGION } from "../../src/domain/ai/index.js";
import { DefaultRuleEvaluator, NoopAiEvaluator } from "../../src/domain/stream/index.js";
import { compileSafeRegex } from "../../src/adapters/re2/index.js";
import { PgMessageRepository } from "../../src/adapters/db-postgres/message-repository.js";
import { NoopMembershipNotifier } from "../../src/adapters/notify/index.js";
import { createLogger } from "../../src/logger.js";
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
import { signDeviceRequest, testVector } from "../helpers/device-signing.js";

const migratorOk = await canConnect(migrateDatabaseUrl());
if (!migratorOk && process.env.CI === "true") {
  throw new Error(`Postgres migrator unreachable at ${migrateDatabaseUrl()}`);
}

const SESSION_SECRET = "test-only-session-secret-32chars!!";
const HOST = "10.0.2.2:8080";

describe.skipIf(!migratorOk)("classify e2e via device API (STH-24)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let boss: PgBoss;
  let sessionCookie: string;
  let csrfCookie: string;
  let ownerId: string;
  let streams: PgStreamRepository;

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();

    boss = await startBoss({
      connectionString: appDatabaseUrl(),
      installSchema: false,
      applicationName: "test-classify-e2e",
      supervise: false,
      test: { __test__enableSpies: true },
    });
    await ensureQueues(boss);

    const queuePublisher = new PgBossQueuePublisher(boss);
    streams = new PgStreamRepository(appPool, queuePublisher);

    const classify = new ClassifyMessage({
      messages: new PgMessageRepository(appPool, queuePublisher),
      streams,
      bodyCodec: new IdentityBodyCodec(),
      ruleEvaluator: new DefaultRuleEvaluator(compileSafeRegex),
      aiEvaluator: new NoopAiEvaluator(),
      notifier: new NoopMembershipNotifier(),
      prepareForClassifier: new PrepareForClassifier({
        optouts: new PgSenderAiOptoutRepository(appPool),
        formatPhone: formatPhoneSender,
        defaultRegion: AI_OPTOUT_DEFAULT_PHONE_REGION,
      }),
    });
    await registerOwnerHandler(
      boss,
      "message.created",
      createMessageCreatedHandler({ classifyMessage: classify }),
      {
        pool: appPool,
        log: createLogger("silent"),
        pollingIntervalSeconds: 0.5,
      },
    );

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-classify-e2e",
        email: "classify-e2e@example.com",
        name: "Classify E2E",
        amr: ["pwd", "otp"],
      },
    });

    const config = loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: appDatabaseUrl(),
      OIDC_ISSUER_URL: mock.issuer,
      OIDC_CLIENT_ID: "sms-gateway-test",
      OIDC_CLIENT_SECRET: "dev-only-test-client-secret",
      OIDC_REDIRECT_URI: "http://127.0.0.1:8080/v1/auth/callback",
      OIDC_AUDIENCE: "sms-gateway-test",
      SESSION_SECRET,
      REQUIRE_MFA: "true",
      OIDC_ALLOW_INSECURE: "true",
      PUBLIC_BASE_URL: "http://10.0.2.2:8080/",
      DEVICE_API_PUBLIC_URL: "http://10.0.2.2:8080",
      DEVICE_ALLOWED_HOSTS: "10.0.2.2:8080,api.sms-gateway.example",
      CORS_ALLOWED_ORIGINS: "http://127.0.0.1:8080",
      PAIR_RATE_LIMIT_PER_IP: "100",
      INGEST_RATE_LIMIT_PER_DEVICE: "1000",
      INGEST_MESSAGE_RATE_LIMIT: "100000",
      INGEST_DEFAULT_PHONE_REGION: "US",
    });

    app = await buildApp(config, {
      pool: appPool,
      queuePublisher,
      auth: {
        config: config.oidc,
        jwtVerifier: createJwtVerifier(config.oidc!, mock.jwksUri),
        skipDiscovery: false,
      },
    });
    await app.ready();

    const login = await completeLogin();
    sessionCookie = login.sessionCookie;
    csrfCookie = login.csrfCookie;
    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { cookie: `${sessionCookie}; ${csrfCookie}` },
    });
    ownerId = (me.json() as { id: string }).id;
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await boss?.stop({ graceful: false, timeout: 5_000 }).catch(() => undefined);
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  async function completeLogin(): Promise<{ sessionCookie: string; csrfCookie: string }> {
    const login = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const oauthCookie = cookieValue(login, "sms_oauth")!;
    const idpRes = await fetch(login.headers.location!, { redirect: "manual" });
    const callbackPath = idpRes.headers.get("location")!.replace("http://127.0.0.1:8080", "");
    const callback = await app.inject({
      method: "GET",
      url: callbackPath,
      headers: { cookie: `sms_oauth=${oauthCookie}` },
    });
    return {
      sessionCookie: `sms_session=${cookieValue(callback, "sms_session")}`,
      csrfCookie: `sms_csrf=${cookieValue(callback, "sms_csrf")}`,
    };
  }

  function userHeaders(): Record<string, string> {
    return {
      cookie: `${sessionCookie}; ${csrfCookie}`,
      origin: "http://127.0.0.1:8080",
      "x-csrf-token": csrfCookie.replace("sms_csrf=", ""),
    };
  }

  async function pairDevice(): Promise<string> {
    const issued = await app.inject({
      method: "POST",
      url: "/v1/pairing-codes",
      headers: userHeaders(),
    });
    const code = (issued.json() as { code: string }).code;
    const pairBody = {
      pairing_code: code,
      alg: "ES256",
      public_key: testVector.testPublicKeySpkiB64url,
      device_info: { platform: "android", app_version: "1.0.0", name: "Classify Phone" },
    };
    const raw = JSON.stringify(pairBody);
    const signed = signDeviceRequest({
      method: "POST",
      path: "/v1/devices/pair",
      host: HOST,
      deviceId: "",
      body: raw,
    });
    const paired = await app.inject({
      method: "POST",
      url: "/v1/devices/pair",
      headers: signed.headers,
      payload: raw,
    });
    expect(paired.statusCode).toBe(201);
    return (paired.json() as { device_id: string }).device_id;
  }

  it("ingests via device API and classifies into a matching stream within 5s", async () => {
    const stream = await streams.insert({
      ownerId,
      name: "E2E OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });

    const deviceId = await pairDevice();
    const body = JSON.stringify({
      messages: [
        {
          device_msg_id: `e2e-cls-${Date.now()}`,
          sender: "+15551234567",
          body: "Your OTP is 424242",
          received_at: "2026-12-09T12:00:00Z",
          sim_slot: 0,
          direction: "inbound",
        },
      ],
    });
    const signed = signDeviceRequest({
      method: "POST",
      path: "/v1/messages:batch",
      host: HOST,
      deviceId,
      body,
    });
    const res = await app.inject({
      method: "POST",
      url: "/v1/messages:batch",
      headers: signed.headers,
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const accepted = (res.json() as { results: Array<{ status: string; id: string }> }).results[0];
    expect(accepted?.status).toBe("accepted");
    const messageId = accepted!.id;

    const deadline = Date.now() + 4_000;
    let membership: { message_id: string; matched_by: string; stream_version: number } | undefined;
    while (Date.now() < deadline) {
      membership = await withOwner(appPool, ownerId, async (client) => {
        const r = await client.query<{
          message_id: string;
          matched_by: string;
          stream_version: number;
        }>(
          `SELECT message_id, matched_by, stream_version
           FROM stream_membership
           WHERE stream_id = $1 AND message_id = $2`,
          [stream.id, messageId],
        );
        return r.rows[0];
      });
      if (membership) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(membership).toEqual({
      message_id: messageId,
      matched_by: "rule",
      stream_version: 1,
    });
  }, 30_000);
});

function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | undefined {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const entry of list) {
    const part = String(entry).split(";")[0] ?? "";
    const [k, ...rest] = part.split("=");
    if (k === name) return rest.join("=");
  }
  return undefined;
}
