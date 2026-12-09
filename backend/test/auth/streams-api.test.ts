import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import {
  CreateStream,
  DeleteStream,
  GetStream,
  ListStreamMessages,
  ListStreams,
  PreviewStream,
  UpdateStream,
} from "../../src/application/use-cases/index.js";
import { IdentityBodyCodec } from "../../src/adapters/body-codec/index.js";
import { PgMessageRepository } from "../../src/adapters/db-postgres/message-repository.js";
import { PgShareReadRateLimiter } from "../../src/adapters/db-postgres/pg-share-read-rate-limiter.js";
import { PgShareRepository } from "../../src/adapters/db-postgres/share-repository.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import { Re2SafeRegexCompiler } from "../../src/adapters/re2/index.js";
import { MemoryQueuePublisher } from "../application/fakes/memory-ports.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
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

describe.skipIf(!migratorOk)("streams owner API (STH-23)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let queue: MemoryQueuePublisher;
  let userApi: OpenApiDoc;
  let aliceSession: string;
  let aliceCsrf: string;
  let bobBearer: string;
  let aliceId: string;
  let bobId: string;

  beforeAll(async () => {
    userApi = await loadUserApi();
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();
    queue = new MemoryQueuePublisher();

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-alice",
        email: "alice@example.com",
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
    const streams = new PgStreamRepository(appPool, queue);
    const messages = new PgMessageRepository(appPool, queue);
    const shares = new PgShareRepository(appPool);
    const shareReadRateLimiter = new PgShareReadRateLimiter(appPool);
    const regex = new Re2SafeRegexCompiler();
    const bodyCodec = new IdentityBodyCodec();

    app = await buildApp(config, {
      pool: appPool,
      queuePublisher: queue,
      auth: {
        config: config.oidc,
        jwtVerifier,
        skipDiscovery: false,
      },
      streamUseCases: {
        createStream: new CreateStream({ streams, regex }),
        listStreams: new ListStreams({ streams, shares }),
        getStream: new GetStream({ streams, shares }),
        updateStream: new UpdateStream({ streams, regex }),
        deleteStream: new DeleteStream({ streams }),
        previewStream: new PreviewStream({ messages, bodyCodec, regex }),
        listStreamMessages: new ListStreamMessages({
          streams,
          shares,
          bodyCodec,
          shareReadRateLimiter,
        }),
        inviteStreamShare: null,
        listStreamShares: null,
        revokeStreamShare: null,
        listIncomingShares: null,
        respondStreamShare: null,
        leaveStreamShare: null,
      },
    });
    await app.ready();

    // Alice via session login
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

    // Bob via admin insert + bearer
    bobId = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, mfa_enrolled) VALUES ('bob@example.com', true) RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [bobId]);
    await admin.query(`INSERT INTO user_identities (owner_id, issuer, sub) VALUES ($1, $2, $3)`, [
      bobId,
      mock.issuer,
      "sub-bob",
    ]);
    bobBearer = await mock.signToken({
      sub: "sub-bob",
      email: "bob@example.com",
      amr: ["pwd", "otp"],
    });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  function aliceHeaders(extra: Record<string, string> = {}) {
    return {
      cookie: `sms_session=${aliceSession}; sms_csrf=${aliceCsrf}`,
      origin: "http://127.0.0.1:8080",
      "x-csrf-token": aliceCsrf,
      "content-type": "application/json",
      ...extra,
    };
  }

  it("CRUD + OpenAPI shapes for owner A", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "OTPs",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["OTP"] }],
      },
    });
    const body = expectOpenApiResponse(userApi, "/v1/streams", "post", created, {
      status: 201,
      contentType: "application/json",
    }) as { id: string; version: number; name: string };
    expect(body.version).toBe(1);
    expect(body.name).toBe("OTPs");

    const listed = await app.inject({
      method: "GET",
      url: "/v1/streams?limit=10",
      cookies: { sms_session: aliceSession },
    });
    expectOpenApiResponse(userApi, "/v1/streams", "get", listed, {
      status: 200,
      contentType: "application/json",
    });

    const got = await app.inject({
      method: "GET",
      url: `/v1/streams/${body.id}`,
      cookies: { sms_session: aliceSession },
    });
    expectOpenApiResponse(userApi, "/v1/streams/{id}", "get", got, {
      status: 200,
      contentType: "application/json",
    });

    const renamed = await app.inject({
      method: "PATCH",
      url: `/v1/streams/${body.id}`,
      headers: aliceHeaders(),
      payload: { name: "OTP renamed" },
    });
    const renamedBody = expectOpenApiResponse(userApi, "/v1/streams/{id}", "patch", renamed, {
      status: 200,
      contentType: "application/json",
    }) as { version: number; name: string };
    expect(renamedBody.version).toBe(1);
    expect(renamedBody.name).toBe("OTP renamed");
    expect(queue.published).toHaveLength(0);

    const redefined = await app.inject({
      method: "PATCH",
      url: `/v1/streams/${body.id}`,
      headers: aliceHeaders(),
      payload: {
        rules_json: [{ type: "sender_equals", value: "Bank" }],
      },
    });
    const redefinedBody = expectOpenApiResponse(userApi, "/v1/streams/{id}", "patch", redefined, {
      status: 200,
      contentType: "application/json",
    }) as { version: number; id: string };
    expect(redefinedBody.version).toBe(2);
    expect(queue.published).toEqual([
      {
        type: "stream.reclassify",
        owner_id: aliceId,
        stream_id: body.id,
        version: 2,
      },
    ]);

    const del = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${body.id}`,
      headers: aliceHeaders(),
    });
    expect(del.statusCode).toBe(204);
  });

  it("rejects malicious regex with field-pathed 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "Evil",
        mode: "rules",
        rules_json: [{ type: "body_regex", pattern: "(a+)+$" }],
      },
    });
    const problem = expectAuthProblem(userApi, "/v1/streams", "post", res, 400) as {
      code: string;
      errors?: Array<{ path: string }>;
    };
    expect(problem.code).toBe("invalid_request");
    expect(problem.errors?.[0]?.path).toBe("rules_json[0].pattern");
  });

  it("rejects empty rules_json and empty groups with path rules (STH-104)", async () => {
    const emptyCreate = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: { name: "Empty", mode: "rules", rules_json: [] },
    });
    const emptyProblem = expectAuthProblem(userApi, "/v1/streams", "post", emptyCreate, 400) as {
      code: string;
      errors?: Array<{ path: string; message: string }>;
    };
    expect(emptyProblem.code).toBe("invalid_request");
    expect(emptyProblem.errors?.[0]?.path).toBe("rules");
    expect(emptyCreate.statusCode).not.toBe(500);

    const emptyGroup = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: { name: "Empty group", mode: "rules", rules_json: [{ type: "or", rules: [] }] },
    });
    const groupProblem = expectAuthProblem(userApi, "/v1/streams", "post", emptyGroup, 400) as {
      errors?: Array<{ path: string }>;
    };
    expect(groupProblem.errors?.[0]?.path).toBe("rules");

    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "Patchable",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "Bank" }],
      },
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };

    const emptyPatch = await app.inject({
      method: "PATCH",
      url: `/v1/streams/${id}`,
      headers: aliceHeaders(),
      payload: { rules_json: [] },
    });
    const patchProblem = expectAuthProblem(
      userApi,
      "/v1/streams/{id}",
      "patch",
      emptyPatch,
      400,
    ) as {
      errors?: Array<{ path: string }>;
    };
    expect(patchProblem.errors?.[0]?.path).toBe("rules");
    expect(emptyPatch.statusCode).not.toBe(500);

    const aiOk = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: { name: "AI empty ok", mode: "ai", rules_json: [] },
    });
    expect(aiOk.statusCode).toBe(201);
  });

  it("RLS: owner B cannot read/patch/delete owner A's stream (404)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "Private",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const { id } = created.json() as { id: string };

    const get = await app.inject({
      method: "GET",
      url: `/v1/streams/${id}`,
      headers: { authorization: `Bearer ${bobBearer}` },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}", "get", get, 404);

    const patch = await app.inject({
      method: "PATCH",
      url: `/v1/streams/${id}`,
      headers: {
        authorization: `Bearer ${bobBearer}`,
        "content-type": "application/json",
      },
      payload: { name: "Stolen" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}", "patch", patch, 404);

    const del = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${id}`,
      headers: { authorization: `Bearer ${bobBearer}` },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}", "delete", del, 404);

    // Still present for Alice
    const still = await app.inject({
      method: "GET",
      url: `/v1/streams/${id}`,
      cookies: { sms_session: aliceSession },
    });
    expect(still.statusCode).toBe(200);
    void bobId;
  });

  it("requires auth", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/streams" });
    expectAuthProblem(userApi, "/v1/streams", "get", res, 401);
  });

  it("STH-106: GET /v1/streams limit 199/200 ok, 201 is 400 not 5xx", async () => {
    for (const limit of [199, 200]) {
      const ok = await app.inject({
        method: "GET",
        url: `/v1/streams?limit=${limit}`,
        cookies: { sms_session: aliceSession },
      });
      expect(ok.statusCode, `limit=${limit}`).toBe(200);
      const body = expectOpenApiResponse(userApi, "/v1/streams", "get", ok, {
        status: 200,
        contentType: "application/json",
      }) as { streams: unknown[]; limit: number };
      expect(body.limit).toBe(limit);
      expect(Array.isArray(body.streams)).toBe(true);
      expect(body.streams.length).toBeLessThanOrEqual(limit);
    }

    const over = await app.inject({
      method: "GET",
      url: "/v1/streams?limit=201",
      cookies: { sms_session: aliceSession },
    });
    expect(over.statusCode).toBe(400);
    expect(over.statusCode).toBeLessThan(500);
    const problem = expectAuthProblem(userApi, "/v1/streams", "get", over, 400) as {
      code: string;
      errors?: Array<{ path?: string }>;
    };
    expect(problem.code).toBe("invalid_request");
    expect(problem.errors?.some((e) => e.path === "limit")).toBe(true);
  });

  it("POST /v1/streams:preview matches OpenAPI and rejects bad rules", async () => {
    const deviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'Alice phone', '{}'::jsonb, 'active') RETURNING id`,
        [aliceId],
      )
    ).rows[0]!.id;

    await withOwner(appPool, aliceId, async (client) => {
      for (let i = 0; i < 5; i += 1) {
        const body = i % 2 === 0 ? Buffer.from("OTP bank", "utf8") : Buffer.from("hello", "utf8");
        await client.query(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'inbound')`,
          [
            aliceId,
            deviceId,
            `preview-${i}`,
            "+1555",
            body,
            new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          ],
        );
      }
    });

    // Bob's message must not be evaluated
    const bobDevice = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'Bob phone', '{}'::jsonb, 'active') RETURNING id`,
        [bobId],
      )
    ).rows[0]!.id;
    await withOwner(appPool, bobId, async (client) => {
      await client.query(
        `INSERT INTO messages (
           owner_id, device_id, device_msg_id, sender, body_ciphertext,
           received_at, sim_slot, direction
         ) VALUES ($1, $2, 'bob-otp', 'Bank', $3, now(), 0, 'inbound')`,
        [bobId, bobDevice, Buffer.from("OTP only for bob", "utf8")],
      );
    });

    const preview = await app.inject({
      method: "POST",
      url: "/v1/streams:preview",
      headers: aliceHeaders(),
      payload: {
        mode: "hybrid",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["OTP"] }],
        ai_prompt: "classify bank",
        limit: 50,
      },
    });
    const body = expectOpenApiResponse(userApi, "/v1/streams:preview", "post", preview, {
      status: 200,
      contentType: "application/json",
    }) as {
      evaluated: number;
      matched: number;
      ai_evaluated: boolean;
      note: string | null;
      matches: Array<{ message_id: string }>;
    };
    expect(body.matched).toBe(3);
    expect(body.ai_evaluated).toBe(false);
    expect(body.note).toMatch(/AI part not evaluated/i);
    expect(body.matches.every((m) => typeof m.message_id === "string")).toBe(true);

    const bad = await app.inject({
      method: "POST",
      url: "/v1/streams:preview",
      headers: aliceHeaders(),
      payload: {
        mode: "rules",
        rules_json: [{ type: "body_regex", pattern: "(a+)+$" }],
      },
    });
    const problem = expectAuthProblem(userApi, "/v1/streams:preview", "post", bad, 400) as {
      errors?: Array<{ path: string }>;
    };
    expect(problem.errors?.[0]?.path).toBe("rules_json[0].pattern");
  });

  it("GET /v1/streams/{id}/messages: cursor pages + RLS 404 for other owner", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "Membership",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;

    const deviceId = (
      await admin.query<{ id: string }>(`SELECT id FROM devices WHERE owner_id = $1 LIMIT 1`, [
        aliceId,
      ])
    ).rows[0]?.id;
    const ensuredDevice =
      deviceId ??
      (
        await admin.query<{ id: string }>(
          `INSERT INTO devices (owner_id, name, platform_info, status)
           VALUES ($1, 'Msg phone', '{}'::jsonb, 'active') RETURNING id`,
          [aliceId],
        )
      ).rows[0]!.id;

    const messageIds: string[] = [];
    await withOwner(appPool, aliceId, async (client) => {
      for (let i = 0; i < 5; i += 1) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'inbound')
           RETURNING id`,
          [
            aliceId,
            ensuredDevice,
            `mem-${i}`,
            `+100${i}`,
            Buffer.from(`member-${i}`, "utf8"),
            new Date(Date.UTC(2026, 5, 1, 0, 0, i)).toISOString(),
          ],
        );
        messageIds.push(inserted.rows[0]!.id);
      }
      const seqs = (
        await client.query<{ last_membership_seq: string }>(
          `UPDATE streams
           SET last_membership_seq = last_membership_seq + $2
           WHERE id = $1
           RETURNING last_membership_seq`,
          [streamId, messageIds.length],
        )
      ).rows[0]!;
      const end = Number(seqs.last_membership_seq);
      const start = end - messageIds.length + 1;
      for (let i = 0; i < messageIds.length; i += 1) {
        await client.query(
          `INSERT INTO stream_membership (
             stream_id, message_id, owner_id, matched_by, confidence, stream_version, membership_seq
           ) VALUES ($1, $2, $3, 'rule', 1.0, 1, $4)`,
          [streamId, messageIds[i], aliceId, start + i],
        );
      }
    });

    const page1 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?limit=2`,
      cookies: { sms_session: aliceSession },
    });
    const p1 = expectOpenApiResponse(userApi, "/v1/streams/{id}/messages", "get", page1, {
      status: 200,
      contentType: "application/json",
    }) as {
      messages: Array<{ id: string; body: string }>;
      next_cursor: string | null;
    };
    expect(p1.messages).toHaveLength(2);
    expect(p1.messages[0]?.body).toBe("member-4");
    expect(p1.next_cursor).toBeTruthy();

    const page2 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?limit=2&cursor=${encodeURIComponent(p1.next_cursor!)}`,
      cookies: { sms_session: aliceSession },
    });
    const p2 = expectOpenApiResponse(userApi, "/v1/streams/{id}/messages", "get", page2, {
      status: 200,
      contentType: "application/json",
    }) as {
      messages: Array<{ id: string; body: string }>;
      next_cursor: string | null;
    };
    expect(p2.messages.map((m) => m.body)).toEqual(["member-2", "member-1"]);

    const page3 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?limit=2&cursor=${encodeURIComponent(p2.next_cursor!)}`,
      cookies: { sms_session: aliceSession },
    });
    const p3 = page3.json() as { messages: Array<{ id: string }>; next_cursor: string | null };
    expect(p3.messages).toHaveLength(1);
    expect(p3.next_cursor).toBeNull();

    const seen = new Set([...p1.messages, ...p2.messages, ...p3.messages].map((m) => m.id));
    expect(seen.size).toBe(5);
    expect([...seen].sort()).toEqual([...messageIds].sort());

    const bobGet = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages`,
      headers: { authorization: `Bearer ${bobBearer}` },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", bobGet, 404);
  });

  it("GET /v1/streams/{id}/messages keyset keeps sub-ms rows and same-ms id ties (STH-79)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "µs membership",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;

    const deviceId = (
      await admin.query<{ id: string }>(`SELECT id FROM devices WHERE owner_id = $1 LIMIT 1`, [
        aliceId,
      ])
    ).rows[0]?.id;
    const ensuredDevice =
      deviceId ??
      (
        await admin.query<{ id: string }>(
          `INSERT INTO devices (owner_id, name, platform_info, status)
           VALUES ($1, 'µs stream phone', '{}'::jsonb, 'active') RETURNING id`,
          [aliceId],
        )
      ).rows[0]!.id;

    const stamps = [
      "2026-07-01T09:00:00.123456+00",
      "2026-07-01T09:00:00.123789+00",
      "2026-07-01T09:00:00.123999+00",
      "2026-07-01T09:00:00.500000+00",
      "2026-07-01T09:00:00.500000+00",
    ];
    const ids: string[] = [];
    await withOwner(appPool, aliceId, async (client) => {
      for (let i = 0; i < stamps.length; i += 1) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, 0, 'inbound')
           RETURNING id`,
          [
            aliceId,
            ensuredDevice,
            `stream-us-${i}`,
            `+200${i}`,
            Buffer.from(`stream-us-${i}`, "utf8"),
            stamps[i],
          ],
        );
        const id = inserted.rows[0]!.id;
        ids.push(id);
      }
      const seqs = (
        await client.query<{ last_membership_seq: string }>(
          `UPDATE streams
           SET last_membership_seq = last_membership_seq + $2
           WHERE id = $1
           RETURNING last_membership_seq`,
          [streamId, ids.length],
        )
      ).rows[0]!;
      const end = Number(seqs.last_membership_seq);
      const start = end - ids.length + 1;
      for (let i = 0; i < ids.length; i += 1) {
        await client.query(
          `INSERT INTO stream_membership (
             stream_id, message_id, owner_id, matched_by, confidence, stream_version, membership_seq
           ) VALUES ($1, $2, $3, 'rule', 1.0, 1, $4)`,
          [streamId, ids[i], aliceId, start + i],
        );
      }
    });

    const expectedOrder = (
      await admin.query<{ id: string }>(
        `SELECT m.id
         FROM stream_membership sm
         INNER JOIN messages m ON m.id = sm.message_id
         WHERE sm.stream_id = $1
         ORDER BY m.received_at DESC, m.id DESC`,
        [streamId],
      )
    ).rows;

    async function collect(limit: number): Promise<string[]> {
      const seen: string[] = [];
      let cursor: string | null = null;
      const maxPages = ids.length + 2;
      for (let page = 0; page < maxPages; page += 1) {
        const url =
          cursor === null
            ? `/v1/streams/${streamId}/messages?limit=${limit}`
            : `/v1/streams/${streamId}/messages?limit=${limit}&cursor=${encodeURIComponent(cursor)}`;
        const res = await app.inject({
          method: "GET",
          url,
          cookies: { sms_session: aliceSession },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as {
          messages: Array<{ id: string }>;
          next_cursor: string | null;
        };
        seen.push(...body.messages.map((m) => m.id));
        if (!body.next_cursor) return seen;
        cursor = body.next_cursor;
      }
      throw new Error(`pagination exceeded ${maxPages} pages for limit=${limit}`);
    }

    for (const limit of [1, 2]) {
      const seen = await collect(limit);
      expect(seen).toEqual(expectedOrder.map((r) => r.id));
      expect(new Set(seen).size).toBe(ids.length);
    }
  });

  it("GET /v1/streams/{id}/messages rejects malformed cursors with 400 (STH-79)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "bad cursor",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;
    const sampleId = "00000000-0000-4000-8000-000000000099";
    const encode = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");

    const cases: Array<{ label: string; cursor: string }> = [
      { label: "garbage base64", cursor: "!!!not-base64!!!" },
      {
        label: "legacy ISO cursor",
        cursor: Buffer.from("2026-01-01T00:00:00.000Z_" + sampleId, "utf8").toString("base64url"),
      },
      { label: "bad JSON", cursor: Buffer.from("{not-json", "utf8").toString("base64url") },
      {
        label: "huge year (t beyond max)",
        cursor: encode({ t: Date.UTC(2200, 0, 1) * 1000 + 1, id: sampleId }),
      },
      { label: "negative year (t < 0)", cursor: encode({ t: -1, id: sampleId }) },
      {
        label: "non-UUID id",
        cursor: encode({ t: Date.UTC(2026, 0, 1) * 1000, id: "not-a-uuid" }),
      },
      {
        label: "extra fields",
        cursor: encode({ t: Date.UTC(2026, 0, 1) * 1000, id: sampleId, extra: true }),
      },
    ];

    for (const c of cases) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?cursor=${encodeURIComponent(c.cursor)}`,
        cookies: { sms_session: aliceSession },
      });
      expect(res.statusCode, c.label).toBe(400);
      const body = res.json() as { code: string; errors?: Array<{ path: string }> };
      expect(body.code, c.label).toBe("invalid_request");
      expect(
        body.errors?.some((e) => e.path === "cursor"),
        c.label,
      ).toBe(true);
    }
  });

  it("preview requires auth", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/streams:preview",
      headers: { "content-type": "application/json" },
      payload: { mode: "rules", rules_json: [{ type: "sender_equals", value: "__inert__" }] },
    });
    expectAuthProblem(userApi, "/v1/streams:preview", "post", res, 401);
  });

  async function ensureDevice(): Promise<string> {
    const deviceId = (
      await admin.query<{ id: string }>(`SELECT id FROM devices WHERE owner_id = $1 LIMIT 1`, [
        aliceId,
      ])
    ).rows[0]?.id;
    if (deviceId) return deviceId;
    return (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'STH-80 phone', '{}'::jsonb, 'active') RETURNING id`,
        [aliceId],
      )
    ).rows[0]!.id;
  }

  it("GET /v1/streams/{id}/messages order=sequence delivers late upload after cursor (STH-80)", async () => {
    const streams = new PgStreamRepository(appPool, queue);
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "resume late",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;
    const deviceId = await ensureDevice();

    const earlyIds: string[] = [];
    await withOwner(appPool, aliceId, async (client) => {
      for (let i = 0; i < 3; i += 1) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'inbound')
           RETURNING id`,
          [
            aliceId,
            deviceId,
            `late-early-${i}`,
            `+300${i}`,
            Buffer.from(`early-${i}`, "utf8"),
            new Date(Date.UTC(2026, 8, 1, 12, 0, i)).toISOString(),
          ],
        );
        earlyIds.push(inserted.rows[0]!.id);
      }
    });
    await streams.addMemberships({
      ownerId: aliceId,
      streamId,
      items: earlyIds.map((messageId) => ({
        messageId,
        matchedBy: "rule",
        confidence: 1,
        streamVersion: 1,
      })),
    });

    const page1 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=sequence&limit=10`,
      cookies: { sms_session: aliceSession },
    });
    const p1 = expectOpenApiResponse(userApi, "/v1/streams/{id}/messages", "get", page1, {
      status: 200,
      contentType: "application/json",
    }) as {
      messages: Array<{ id: string; body: string; membership_seq: number }>;
      next_cursor: string;
      order: string;
    };
    expect(p1.order).toBe("sequence");
    expect(p1.messages.map((m) => m.body)).toEqual(["early-0", "early-1", "early-2"]);
    expect(p1.messages.map((m) => m.membership_seq)).toEqual([1, 2, 3]);
    expect(p1.next_cursor).toBeTruthy();

    // Late upload: old received_at, but membership joins after the cursor.
    let lateId = "";
    await withOwner(appPool, aliceId, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO messages (
           owner_id, device_id, device_msg_id, sender, body_ciphertext,
           received_at, sim_slot, direction
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'inbound')
         RETURNING id`,
        [
          aliceId,
          deviceId,
          "late-backlog",
          "+3099",
          Buffer.from("late-backlog", "utf8"),
          new Date(Date.UTC(2026, 0, 1, 0, 0, 0)).toISOString(),
        ],
      );
      lateId = inserted.rows[0]!.id;
    });
    await streams.addMemberships({
      ownerId: aliceId,
      streamId,
      items: [{ messageId: lateId, matchedBy: "rule", confidence: 1, streamVersion: 1 }],
    });

    const page2 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=sequence&limit=10&cursor=${encodeURIComponent(p1.next_cursor)}`,
      cookies: { sms_session: aliceSession },
    });
    const p2 = expectOpenApiResponse(userApi, "/v1/streams/{id}/messages", "get", page2, {
      status: 200,
      contentType: "application/json",
    }) as {
      messages: Array<{ id: string; body: string; membership_seq: number }>;
      next_cursor: string;
    };
    expect(p2.messages).toHaveLength(1);
    expect(p2.messages[0]?.id).toBe(lateId);
    expect(p2.messages[0]?.body).toBe("late-backlog");
    expect(p2.messages[0]?.membership_seq).toBe(4);

    // Browse order still newest-first by received_at (late message first).
    const browse = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?limit=10`,
      cookies: { sms_session: aliceSession },
    });
    const b = browse.json() as {
      messages: Array<{ id: string; body: string }>;
      order: string;
      next_cursor: string | null;
    };
    expect(b.order).toBe("received_at");
    expect(b.messages[0]?.body).toBe("early-2");
    expect(b.messages.map((m) => m.body)).toEqual([
      "early-2",
      "early-1",
      "early-0",
      "late-backlog",
    ]);
    expect(b.next_cursor).toBeNull();
  });

  it("GET /v1/streams/{id}/messages order=sequence delivers reclassified membership (STH-80)", async () => {
    const streams = new PgStreamRepository(appPool, queue);
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "resume reclass",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;
    const deviceId = await ensureDevice();

    let msgA = "";
    let msgB = "";
    await withOwner(appPool, aliceId, async (client) => {
      for (const [key, stamp] of [
        ["reclass-a", "2026-09-01T10:00:00Z"],
        ["reclass-b", "2026-09-01T11:00:00Z"],
      ] as const) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'inbound')
           RETURNING id`,
          [aliceId, deviceId, key, "+4000", Buffer.from(key, "utf8"), stamp],
        );
        if (key === "reclass-a") msgA = inserted.rows[0]!.id;
        else msgB = inserted.rows[0]!.id;
      }
    });

    await streams.addMemberships({
      ownerId: aliceId,
      streamId,
      items: [
        { messageId: msgA, matchedBy: "rule", confidence: 1, streamVersion: 1 },
        { messageId: msgB, matchedBy: "rule", confidence: 1, streamVersion: 1 },
      ],
    });

    const page1 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=sequence&limit=10`,
      cookies: { sms_session: aliceSession },
    });
    const p1 = page1.json() as { next_cursor: string; messages: Array<{ membership_seq: number }> };
    expect(p1.messages.map((m) => m.membership_seq)).toEqual([1, 2]);

    // Remove B (simulate rule change), then re-add → new sequence after cursor.
    await streams.removeMembership({ ownerId: aliceId, streamId, messageId: msgB });
    await streams.addMemberships({
      ownerId: aliceId,
      streamId,
      items: [{ messageId: msgB, matchedBy: "rule", confidence: 1, streamVersion: 2 }],
    });

    const page2 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=sequence&limit=10&cursor=${encodeURIComponent(p1.next_cursor)}`,
      cookies: { sms_session: aliceSession },
    });
    const p2 = page2.json() as {
      messages: Array<{ id: string; membership_seq: number; stream_version: number }>;
    };
    expect(p2.messages).toHaveLength(1);
    expect(p2.messages[0]?.id).toBe(msgB);
    expect(p2.messages[0]?.membership_seq).toBe(3);
    expect(p2.messages[0]?.stream_version).toBe(2);
  });

  it("GET /v1/streams/{id}/messages order=sequence has no skips/duplicates across polls (STH-80)", async () => {
    const streams = new PgStreamRepository(appPool, queue);
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "resume pages",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;
    const deviceId = await ensureDevice();

    const ids: string[] = [];
    await withOwner(appPool, aliceId, async (client) => {
      for (let i = 0; i < 7; i += 1) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 0, 'inbound')
           RETURNING id`,
          [
            aliceId,
            deviceId,
            `seq-page-${i}`,
            `+500${i}`,
            Buffer.from(`seq-${i}`, "utf8"),
            new Date(Date.UTC(2026, 9, 1, 0, 0, i)).toISOString(),
          ],
        );
        ids.push(inserted.rows[0]!.id);
      }
    });
    await streams.addMemberships({
      ownerId: aliceId,
      streamId,
      items: ids.map((messageId) => ({
        messageId,
        matchedBy: "rule",
        confidence: 1,
        streamVersion: 1,
      })),
    });

    const seen: string[] = [];
    const seqs: number[] = [];
    let cursor: string | null = null;
    const maxPages = ids.length + 3;
    for (let page = 0; page < maxPages; page += 1) {
      const url =
        cursor === null
          ? `/v1/streams/${streamId}/messages?order=sequence&limit=2`
          : `/v1/streams/${streamId}/messages?order=sequence&limit=2&cursor=${encodeURIComponent(cursor)}`;
      const res = await app.inject({
        method: "GET",
        url,
        cookies: { sms_session: aliceSession },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        messages: Array<{ id: string; membership_seq: number }>;
        next_cursor: string;
      };
      expect(body.next_cursor).toBeTruthy();
      if (body.messages.length === 0) break;
      seen.push(...body.messages.map((m) => m.id));
      seqs.push(...body.messages.map((m) => m.membership_seq));
      cursor = body.next_cursor;
    }
    expect(seen).toEqual(ids);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(seen).size).toBe(ids.length);
  });

  it("GET /v1/streams/{id}/messages rejects bad and cross-mode cursors with 400 (STH-80)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "cursor modes",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;
    const encode = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const browseCursor = encode({
      t: Date.UTC(2026, 0, 1) * 1000,
      id: "00000000-0000-4000-8000-000000000099",
    });
    const resumeCursor = encode({ s: 3 });

    const crossResume = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=sequence&cursor=${encodeURIComponent(browseCursor)}`,
      cookies: { sms_session: aliceSession },
    });
    expect(crossResume.statusCode).toBe(400);
    expect((crossResume.json() as { code: string }).code).toBe("invalid_request");

    const crossBrowse = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=received_at&cursor=${encodeURIComponent(resumeCursor)}`,
      cookies: { sms_session: aliceSession },
    });
    expect(crossBrowse.statusCode).toBe(400);
    expect((crossBrowse.json() as { code: string }).code).toBe("invalid_request");

    const badResume = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=sequence&cursor=${encodeURIComponent(encode({ s: -1 }))}`,
      cookies: { sms_session: aliceSession },
    });
    expect(badResume.statusCode).toBe(400);

    const badOrder = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?order=created_at`,
      cookies: { sms_session: aliceSession },
    });
    expect(badOrder.statusCode).toBe(400);
  });

  it("concurrent membership inserts serialize; resume poll never skips (STH-80)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: aliceHeaders(),
      payload: {
        name: "resume concurrency",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    const streamId = (created.json() as { id: string }).id;
    const deviceId = await ensureDevice();

    let msg1 = "";
    let msg2 = "";
    await withOwner(appPool, aliceId, async (client) => {
      for (const key of ["conc-1", "conc-2"] as const) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, now(), 0, 'inbound')
           RETURNING id`,
          [aliceId, deviceId, key, "+6000", Buffer.from(key, "utf8")],
        );
        if (key === "conc-1") msg1 = inserted.rows[0]!.id;
        else msg2 = inserted.rows[0]!.id;
      }
    });

    // Row-lock allocation: TxB cannot allocate until TxA commits, so a
    // higher seq never becomes visible before a lower one (unlike BIGSERIAL).
    const clientA = await appPool.connect();
    const clientB = await appPool.connect();
    try {
      await clientA.query("BEGIN");
      await clientA.query(`SELECT set_config('app.owner_id', $1, true)`, [aliceId]);
      const allocA = await clientA.query<{ last_membership_seq: string }>(
        `UPDATE streams
         SET last_membership_seq = last_membership_seq + 1
         WHERE id = $1
         RETURNING last_membership_seq`,
        [streamId],
      );
      expect(Number(allocA.rows[0]!.last_membership_seq)).toBe(1);
      await clientA.query(
        `INSERT INTO stream_membership (
           stream_id, message_id, owner_id, matched_by, confidence, stream_version, membership_seq
         ) VALUES ($1, $2, $3, 'rule', 1.0, 1, 1)`,
        [streamId, msg1, aliceId],
      );

      // Poll while TxA is open: uncommitted membership must be invisible.
      const mid = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?order=sequence&limit=10`,
        cookies: { sms_session: aliceSession },
      });
      expect(mid.statusCode).toBe(200);
      expect((mid.json() as { messages: unknown[] }).messages).toEqual([]);

      await clientB.query("BEGIN");
      await clientB.query(`SELECT set_config('app.owner_id', $1, true)`, [aliceId]);
      const allocBPromise = clientB.query<{ last_membership_seq: string }>(
        `UPDATE streams
         SET last_membership_seq = last_membership_seq + 1
         WHERE id = $1
         RETURNING last_membership_seq`,
        [streamId],
      );

      await new Promise((r) => setTimeout(r, 50));
      await clientA.query("COMMIT");

      const allocB = await allocBPromise;
      expect(Number(allocB.rows[0]!.last_membership_seq)).toBe(2);
      await clientB.query(
        `INSERT INTO stream_membership (
           stream_id, message_id, owner_id, matched_by, confidence, stream_version, membership_seq
         ) VALUES ($1, $2, $3, 'rule', 1.0, 1, 2)`,
        [streamId, msg2, aliceId],
      );

      // Poll after A committed but before B commits: only seq 1.
      const afterA = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?order=sequence&limit=10`,
        cookies: { sms_session: aliceSession },
      });
      const afterABody = afterA.json() as {
        messages: Array<{ id: string; membership_seq: number }>;
        next_cursor: string;
      };
      expect(afterABody.messages.map((m) => m.id)).toEqual([msg1]);
      expect(afterABody.messages[0]?.membership_seq).toBe(1);

      await clientB.query("COMMIT");

      const afterB = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?order=sequence&limit=10&cursor=${encodeURIComponent(afterABody.next_cursor)}`,
        cookies: { sms_session: aliceSession },
      });
      const afterBBody = afterB.json() as {
        messages: Array<{ id: string; membership_seq: number }>;
      };
      expect(afterBBody.messages.map((m) => m.id)).toEqual([msg2]);
      expect(afterBBody.messages[0]?.membership_seq).toBe(2);
    } finally {
      try {
        await clientA.query("ROLLBACK");
      } catch {
        /* already committed */
      }
      try {
        await clientB.query("ROLLBACK");
      } catch {
        /* already committed */
      }
      clientA.release();
      clientB.release();
    }
  });
});
