import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import { AesGcmBodyCodec, DekCache } from "../../src/adapters/body-codec/index.js";
import { MemoryKeyWrapper } from "../../src/adapters/key-wrapper/index.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import { PgUserKeyRepository } from "../../src/adapters/db-postgres/user-key-repository.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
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

describe.skipIf(!migratorOk)("shared stream reads (STH-73)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let userApi: OpenApiDoc;
  let bodyCodec: AesGcmBodyCodec;
  let streams: PgStreamRepository;
  let queue: MemoryQueuePublisher;

  let aliceSession: string;
  let aliceCsrf: string;
  let aliceId: string;
  let bobSession: string;
  let bobCsrf: string;
  let bobId: string;
  let carolSession: string;
  let carolCsrf: string;
  let carolId: string;
  let bobPat: string;
  let carolPat: string;
  let streamId: string;
  let shareId: string;
  let aliceDeviceId: string;
  let messageIds: string[] = [];

  async function headersFor(session: string, csrf: string) {
    return {
      cookie: `sms_session=${session}; sms_csrf=${csrf}`,
      "x-csrf-token": csrf,
      origin: "http://127.0.0.1:8080",
      "content-type": "application/json",
    };
  }

  async function loginAs(claims: {
    sub: string;
    email: string;
    name: string;
  }): Promise<{ session: string; csrf: string; id: string }> {
    const login = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const oauthCookie = cookieValue(login, "sms_oauth")!;
    const idpRes = await fetch(login.headers.location!, { redirect: "manual" });
    const callbackUrl = new URL(idpRes.headers.get("location")!);
    const code = callbackUrl.searchParams.get("code");
    if (code) {
      mock.setCodeClaims(code, { ...claims, amr: ["pwd", "otp"] });
    }
    const callbackPath = callbackUrl.toString().replace("http://127.0.0.1:8080", "");
    const callback = await app.inject({
      method: "GET",
      url: callbackPath,
      cookies: { sms_oauth: oauthCookie },
    });
    expect(callback.statusCode).toBe(302);
    const session = cookieValue(callback, "sms_session")!;
    const csrf = cookieValue(callback, "sms_csrf")!;
    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      cookies: { sms_session: session },
    });
    expect(me.statusCode).toBe(200);
    return { session, csrf, id: (me.json() as { id: string }).id };
  }

  beforeAll(async () => {
    userApi = await loadUserApi();
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();
    queue = new MemoryQueuePublisher();
    streams = new PgStreamRepository(appPool, queue);

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-alice-sth73",
        email: "alice-sth73@example.com",
        name: "Alice Owner",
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
    bodyCodec = new AesGcmBodyCodec({
      keyWrapper: new MemoryKeyWrapper(),
      userKeys: new PgUserKeyRepository(appPool),
      cache: new DekCache({ ttlMs: 300_000, maxEntries: 100 }),
    });

    app = await buildApp(config, {
      pool: appPool,
      queuePublisher: queue,
      bodyCodec,
      auth: {
        config: config.oidc,
        jwtVerifier,
        skipDiscovery: false,
      },
    });
    await app.ready();

    const alice = await loginAs({
      sub: "sub-alice-sth73",
      email: "alice-sth73@example.com",
      name: "Alice Owner",
    });
    aliceSession = alice.session;
    aliceCsrf = alice.csrf;
    aliceId = alice.id;

    const bob = await loginAs({
      sub: "sub-bob-sth73",
      email: "bob-sth73@example.com",
      name: "Bob Grantee",
    });
    bobSession = bob.session;
    bobCsrf = bob.csrf;
    bobId = bob.id;

    const carol = await loginAs({
      sub: "sub-carol-sth73",
      email: "carol-sth73@example.com",
      name: "Carol Stranger",
    });
    carolSession = carol.session;
    carolCsrf = carol.csrf;
    carolId = carol.id;

    // Ensure owner and grantee have distinct DEKs before encrypting.
    await bodyCodec.encode(
      { ownerId: aliceId, deviceId: "00000000-0000-4000-8000-0000000000d1", deviceMsgId: "warmup" },
      "alice-warmup",
    );
    await bodyCodec.encode(
      { ownerId: bobId, deviceId: "00000000-0000-4000-8000-0000000000d2", deviceMsgId: "warmup" },
      "bob-warmup",
    );
    const aliceKey = await admin.query<{ wrapped_dek: Buffer }>(
      `SELECT wrapped_dek FROM user_keys WHERE owner_id = $1 ORDER BY dek_version DESC LIMIT 1`,
      [aliceId],
    );
    const bobKey = await admin.query<{ wrapped_dek: Buffer }>(
      `SELECT wrapped_dek FROM user_keys WHERE owner_id = $1 ORDER BY dek_version DESC LIMIT 1`,
      [bobId],
    );
    expect(aliceKey.rows[0]?.wrapped_dek.equals(bobKey.rows[0]!.wrapped_dek)).toBe(false);

    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(aliceSession, aliceCsrf),
      payload: {
        name: "Parent alerts",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["OTP"] }],
        ai_prompt: "secret prompt",
      },
    });
    expect(created.statusCode).toBe(201);
    streamId = (created.json() as { id: string }).id;

    aliceDeviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'alice-phone', '{}'::jsonb, 'active') RETURNING id`,
        [aliceId],
      )
    ).rows[0]!.id;

    const bodies = ["OTP one", "OTP two", "OTP three"];
    messageIds = [];
    for (let i = 0; i < bodies.length; i += 1) {
      const deviceMsgId = `sth73-${i}`;
      const ciphertext = await bodyCodec.encode(
        { ownerId: aliceId, deviceId: aliceDeviceId, deviceMsgId },
        bodies[i]!,
      );
      const msgId = await withOwner(appPool, aliceId, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 1, 'inbound')
           RETURNING id`,
          [
            aliceId,
            aliceDeviceId,
            deviceMsgId,
            "+1555000",
            Buffer.from(ciphertext),
            new Date(Date.UTC(2026, 11, 1, 12, i, 0)).toISOString(),
          ],
        );
        return rows[0]!.id;
      });
      messageIds.push(msgId);
    }

    await streams.addMemberships({
      ownerId: aliceId,
      streamId,
      items: messageIds.map((messageId) => ({
        messageId,
        matchedBy: "rule" as const,
        confidence: null,
        streamVersion: 1,
      })),
    });

    // Non-member inbox message with OTP — must never appear in stream search (STH-91 M2).
    {
      const deviceMsgId = "sth73-orphan-otp";
      const ciphertext = await bodyCodec.encode(
        { ownerId: aliceId, deviceId: aliceDeviceId, deviceMsgId },
        "OTP orphan-not-in-stream",
      );
      await withOwner(appPool, aliceId, async (client) => {
        await client.query(
          `INSERT INTO messages (
             owner_id, device_id, device_msg_id, sender, body_ciphertext,
             received_at, sim_slot, direction
           ) VALUES ($1, $2, $3, $4, $5, $6, 1, 'inbound')`,
          [
            aliceId,
            aliceDeviceId,
            deviceMsgId,
            "+1555000",
            Buffer.from(ciphertext),
            new Date(Date.UTC(2026, 11, 1, 12, 59, 0)).toISOString(),
          ],
        );
      });
    }

    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await headersFor(aliceSession, aliceCsrf),
      payload: { email: "bob-sth73@example.com" },
    });
    expect(invite.statusCode).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    shareId = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === "bob-sth73@example.com")!.id;

    const accepted = await app.inject({
      method: "POST",
      url: `/v1/shares/${shareId}/accept`,
      headers: await headersFor(bobSession, bobCsrf),
    });
    expect(accepted.statusCode).toBe(200);

    const bobToken = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: await headersFor(bobSession, bobCsrf),
      payload: { name: "bob-pat" },
    });
    expect(bobToken.statusCode).toBe(201);
    bobPat = (bobToken.json() as { token: string }).token;

    const carolToken = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: await headersFor(carolSession, carolCsrf),
      payload: { name: "carol-pat" },
    });
    expect(carolToken.statusCode).toBe(201);
    carolPat = (carolToken.json() as { token: string }).token;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  it("grantee session and PAT see shared stream in list/get with exact shared key set", async () => {
    for (const auth of [
      { headers: await headersFor(bobSession, bobCsrf), label: "session" },
      { headers: { authorization: `Bearer ${bobPat}` }, label: "pat" },
    ]) {
      const list = await app.inject({
        method: "GET",
        url: "/v1/streams",
        headers: auth.headers,
      });
      expect(list.statusCode, auth.label).toBe(200);
      expectOpenApiResponse(userApi, "/v1/streams", "get", list, {
        status: 200,
        contentType: "application/json",
      });
      const streamsBody = list.json() as {
        streams: Array<Record<string, unknown>>;
      };
      const shared = streamsBody.streams.find((s) => s.id === streamId);
      expect(shared, auth.label).toBeDefined();
      expect(shared!.shared).toBe(true);
      expect(Object.keys(shared!).sort()).toEqual(
        [
          "backfill_status",
          "created_at",
          "id",
          "mode",
          "name",
          "owner",
          "shared",
          "updated_at",
          "version",
        ].sort(),
      );
      expect(shared).not.toHaveProperty("rules_json");
      expect(shared).not.toHaveProperty("ai_prompt");
      expect(shared!.owner).toEqual({
        display_name: "Alice Owner",
        email: "alice-sth73@example.com",
      });

      const get = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}`,
        headers: auth.headers,
      });
      expect(get.statusCode, auth.label).toBe(200);
      expectOpenApiResponse(userApi, "/v1/streams/{id}", "get", get, {
        status: 200,
        contentType: "application/json",
      });
      const one = get.json() as Record<string, unknown>;
      expect(one.shared).toBe(true);
      expect(one).not.toHaveProperty("rules_json");
      expect(one).not.toHaveProperty("ai_prompt");
    }

    const ownedList = await app.inject({
      method: "GET",
      url: "/v1/streams",
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    const owned = (ownedList.json() as { streams: Array<Record<string, unknown>> }).streams.find(
      (s) => s.id === streamId,
    );
    expect(owned?.shared).toBe(false);
    expect(owned).toHaveProperty("rules_json");
    expect(owned).toHaveProperty("ai_prompt");
  });

  it("grantee session and PAT read shared messages with full history and reduced fields", async () => {
    for (const auth of [
      { headers: await headersFor(bobSession, bobCsrf), label: "session" },
      { headers: { authorization: `Bearer ${bobPat}` }, label: "pat" },
    ]) {
      const beforeAudits = await admin.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_log
         WHERE owner_id = $1 AND stream_id = $2 AND action = 'share.read'`,
        [aliceId, streamId],
      );
      const before = Number(beforeAudits.rows[0]!.n);

      const res = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?limit=50`,
        headers: auth.headers,
      });
      expect(res.statusCode, auth.label).toBe(200);
      expectOpenApiResponse(userApi, "/v1/streams/{id}/messages", "get", res, {
        status: 200,
        contentType: "application/json",
      });
      const body = res.json() as {
        messages: Array<Record<string, unknown>>;
        next_cursor: string | null;
      };
      expect(body.messages).toHaveLength(3);
      expect(body.next_cursor).toBeNull();
      for (const msg of body.messages) {
        expect(Object.keys(msg).sort()).toEqual(
          ["body", "direction", "id", "membership_seq", "received_at", "sender"].sort(),
        );
        expect(msg).not.toHaveProperty("device_id");
        expect(msg).not.toHaveProperty("sim_slot");
        expect(msg).not.toHaveProperty("matched_by");
        expect(msg).not.toHaveProperty("confidence");
        expect(msg).not.toHaveProperty("stream_version");
      }
      expect(body.messages.map((m) => m.body).sort()).toEqual(["OTP one", "OTP three", "OTP two"]);

      const afterAudits = await admin.query<{ n: string; message_count: number | null }>(
        `SELECT count(*)::text AS n,
                (SELECT message_count FROM audit_log
                 WHERE owner_id = $1 AND stream_id = $2 AND action = 'share.read'
                 ORDER BY at DESC LIMIT 1) AS message_count
         FROM audit_log
         WHERE owner_id = $1 AND stream_id = $2 AND action = 'share.read'`,
        [aliceId, streamId],
      );
      expect(Number(afterAudits.rows[0]!.n)).toBe(before + 1);
      expect(afterAudits.rows[0]!.message_count).toBe(3);

      const shareRow = await admin.query<{ last_read_at: Date | null }>(
        `SELECT last_read_at FROM stream_shares WHERE id = $1`,
        [shareId],
      );
      expect(shareRow.rows[0]?.last_read_at).toBeInstanceOf(Date);
    }
  });

  it("GET /v1/messages for the grantee never returns shared messages", async () => {
    const inbox = await app.inject({
      method: "GET",
      url: "/v1/messages",
      headers: await headersFor(bobSession, bobCsrf),
    });
    expect(inbox.statusCode).toBe(200);
    const body = inbox.json() as { messages: Array<{ id: string; body: string }> };
    expect(body.messages.map((m) => m.id)).not.toEqual(expect.arrayContaining(messageIds));
    expect(body.messages.every((m) => !String(m.body).includes("OTP"))).toBe(true);

    const patInbox = await app.inject({
      method: "GET",
      url: "/v1/messages",
      headers: { authorization: `Bearer ${bobPat}` },
    });
    expect(patInbox.statusCode).toBe(200);
    const patBody = patInbox.json() as { messages: Array<{ id: string }> };
    expect(patBody.messages.map((m) => m.id)).not.toEqual(expect.arrayContaining(messageIds));
  });

  it("non-grantee session and PAT get uniform 404 and do not see the stream in the list", async () => {
    for (const auth of [
      { headers: await headersFor(carolSession, carolCsrf), label: "session" },
      { headers: { authorization: `Bearer ${carolPat}` }, label: "pat" },
    ]) {
      const list = await app.inject({
        method: "GET",
        url: "/v1/streams",
        headers: auth.headers,
      });
      expect(list.statusCode, auth.label).toBe(200);
      const streamsBody = list.json() as { streams: Array<{ id: string }> };
      expect(streamsBody.streams.some((s) => s.id === streamId)).toBe(false);

      const get = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}`,
        headers: auth.headers,
      });
      expectAuthProblem(userApi, "/v1/streams/{id}", "get", get, 404);

      const messages = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages`,
        headers: auth.headers,
      });
      expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", messages, 404);
    }
    expect(carolId).toBeTruthy();
  });

  it("owner session and PAT can search stream messages with q (STH-91)", async () => {
    const aliceToken = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: await headersFor(aliceSession, aliceCsrf),
      payload: { name: "alice-search-pat" },
    });
    expect(aliceToken.statusCode).toBe(201);
    const alicePat = (aliceToken.json() as { token: string }).token;

    for (const auth of [
      { headers: await headersFor(aliceSession, aliceCsrf), label: "session" },
      { headers: { authorization: `Bearer ${alicePat}` }, label: "pat" },
    ]) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?q=OTP&limit=10`,
        headers: auth.headers,
      });
      expect(res.statusCode, auth.label).toBe(200);
      expectOpenApiResponse(userApi, "/v1/streams/{id}/messages", "get", res, {
        status: 200,
        contentType: "application/json",
      });
      const body = res.json() as { messages: Array<{ body: string }> };
      expect(body.messages.map((m) => m.body).sort()).toEqual(["OTP one", "OTP three", "OTP two"]);
      expect(body.messages.some((m) => m.body.includes("orphan"))).toBe(false);
    }
  });

  it("shared grantee with q gets search_not_supported_for_shared_stream (uniform)", async () => {
    const withMatch = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=OTP`,
      headers: await headersFor(bobSession, bobCsrf),
    });
    const withoutMatch = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=nomatch-zzzz`,
      headers: await headersFor(bobSession, bobCsrf),
    });
    expect(withMatch.statusCode).toBe(400);
    expect(withoutMatch.statusCode).toBe(400);
    const matchBody = withMatch.json() as { code: string; detail: string; status: number };
    const noMatchBody = withoutMatch.json() as { code: string; detail: string; status: number };
    expect(matchBody.code).toBe("search_not_supported_for_shared_stream");
    expect(noMatchBody.code).toBe("search_not_supported_for_shared_stream");
    expect(matchBody).toEqual(noMatchBody);

    const patMatch = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=OTP`,
      headers: { authorization: `Bearer ${bobPat}` },
    });
    expect(patMatch.statusCode).toBe(400);
    expect((patMatch.json() as { code: string }).code).toBe(
      "search_not_supported_for_shared_stream",
    );
  });

  it("non-member with q gets the same 404 as without q (STH-91)", async () => {
    const withoutQ = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    const withQ = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=OTP`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", withoutQ, 404);
    expect(withQ.statusCode).toBe(404);
    expect((withQ.json() as { code: string }).code).toBe("not_found");
    expect(withQ.body).toBe(withoutQ.body);
  });

  it("rejects q validation boundaries and repeated q with 400 (not 5xx)", async () => {
    const tooLong = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=${"a".repeat(201)}`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", tooLong, 400);
    expect(
      (tooLong.json() as { errors?: Array<{ path: string }> }).errors?.some((e) => e.path === "q"),
    ).toBe(true);

    const maxMinusOne = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=${"a".repeat(199)}`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expect(maxMinusOne.statusCode).toBe(200);

    const atMax = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=${"a".repeat(200)}`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expect(atMax.statusCode).toBe(200);

    const repeated = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=a&q=b`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", repeated, 400);

    const nulQ = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?q=${encodeURIComponent("x\u0000y")}`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", nulQ, 400);
  });

  it("pending and revoked grantees with q get the same 404 as without q", async () => {
    const pendingStream = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(aliceSession, aliceCsrf),
      payload: {
        name: "Pending search stream",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["OTP"] }],
      },
    });
    expect(pendingStream.statusCode).toBe(201);
    const pendingStreamId = (pendingStream.json() as { id: string }).id;

    const inviteCarol = await app.inject({
      method: "POST",
      url: `/v1/streams/${pendingStreamId}/shares`,
      headers: await headersFor(aliceSession, aliceCsrf),
      payload: { email: "carol-sth73@example.com" },
    });
    expect(inviteCarol.statusCode).toBe(201);
    const pendingShareId = (
      (
        await app.inject({
          method: "GET",
          url: `/v1/streams/${pendingStreamId}/shares`,
          headers: await headersFor(aliceSession, aliceCsrf),
        })
      ).json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === "carol-sth73@example.com")!.id;

    const pendingWithout = await app.inject({
      method: "GET",
      url: `/v1/streams/${pendingStreamId}/messages`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    const pendingWithQ = await app.inject({
      method: "GET",
      url: `/v1/streams/${pendingStreamId}/messages?q=OTP`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    expect(pendingWithout.statusCode).toBe(404);
    expect(pendingWithQ.statusCode).toBe(404);
    expect(pendingWithQ.body).toBe(pendingWithout.body);

    const accept = await app.inject({
      method: "POST",
      url: `/v1/shares/${pendingShareId}/accept`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    expect(accept.statusCode).toBe(200);
    const revoke = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${pendingStreamId}/shares/${pendingShareId}`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expect(revoke.statusCode).toBe(204);

    const revokedWithout = await app.inject({
      method: "GET",
      url: `/v1/streams/${pendingStreamId}/messages`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    const revokedWithQ = await app.inject({
      method: "GET",
      url: `/v1/streams/${pendingStreamId}/messages?q=OTP`,
      headers: await headersFor(carolSession, carolCsrf),
    });
    expect(revokedWithout.statusCode).toBe(404);
    expect(revokedWithQ.statusCode).toBe(404);
    expect(revokedWithQ.body).toBe(revokedWithout.body);
  });

  it("after revoke, next reads return uniform 404 including with an old cursor (session and PAT)", async () => {
    const page = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/messages?limit=1`,
      headers: await headersFor(bobSession, bobCsrf),
    });
    expect(page.statusCode).toBe(200);
    const cursor = (page.json() as { next_cursor: string | null }).next_cursor;
    expect(cursor).toBeTruthy();

    const revoke = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${streamId}/shares/${shareId}`,
      headers: await headersFor(aliceSession, aliceCsrf),
    });
    expect(revoke.statusCode).toBe(204);

    for (const auth of [
      { headers: await headersFor(bobSession, bobCsrf), label: "session" },
      { headers: { authorization: `Bearer ${bobPat}` }, label: "pat" },
    ]) {
      const get = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}`,
        headers: auth.headers,
      });
      expectAuthProblem(userApi, "/v1/streams/{id}", "get", get, 404);

      const messages = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages`,
        headers: auth.headers,
      });
      expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", messages, 404);

      const withCursor = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamId}/messages?cursor=${encodeURIComponent(cursor!)}`,
        headers: auth.headers,
      });
      expectAuthProblem(userApi, "/v1/streams/{id}/messages", "get", withCursor, 404);

      const list = await app.inject({
        method: "GET",
        url: "/v1/streams",
        headers: auth.headers,
      });
      expect(
        (list.json() as { streams: Array<{ id: string }> }).streams.some((s) => s.id === streamId),
      ).toBe(false);
    }
  });
});
