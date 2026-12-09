/**
 * STH-74 — Stream sharing tenant-isolation and security suite.
 *
 * Covers every row of the Phase 7 risk table (docs/design/stream-sharing.md §8)
 * at the DB (SECURITY DEFINER + RLS) and HTTP (Fastify) layers.
 *
 * MCP tools and stream-scoped agent keys do not exist yet (STH-34 / STH-26/27).
 * Their future access path is the same REST surface exercised here via owner
 * PATs (`GET /v1/streams`, `GET /v1/streams/{id}`, `GET /v1/streams/{id}/messages`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import { AesGcmBodyCodec, DekCache } from "../../src/adapters/body-codec/index.js";
import { MemoryKeyWrapper } from "../../src/adapters/key-wrapper/index.js";
import { PgShareRepository } from "../../src/adapters/db-postgres/share-repository.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import { PgUserKeyRepository } from "../../src/adapters/db-postgres/user-key-repository.js";
import { PgUserRepository } from "../../src/adapters/db-postgres/user-repository.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
import { DeleteUserData } from "../../src/application/use-cases/delete-user-data.js";
import type { BodyCodec, BodyCodecContext } from "../../src/ports/outbound/body-codec.js";
import {
  MAX_PENDING_SHARES_PER_OWNER,
  MAX_SHARES_PER_STREAM,
  SHARE_INVITES_PER_HOUR,
  SHARE_READS_PER_MINUTE,
} from "../../src/domain/share/invite.js";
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
import { signDeviceRequest, testVector } from "../helpers/device-signing.js";

const migratorOk = await canConnect(migrateDatabaseUrl());
if (!migratorOk && process.env.CI === "true") {
  throw new Error(`Postgres migrator unreachable at ${migrateDatabaseUrl()}`);
}

const SESSION_SECRET = "test-only-session-secret-32chars!!";
const SECRET_BODY = "OTP-SECRET-BODY-sth74-never-log";
const SECRET_EMAIL = "invitee-secret-sth74@example.com";

type LogCapture = { lines: string[]; write(chunk: string): void };

function createLogCapture(): LogCapture {
  const lines: string[] = [];
  return {
    lines,
    write(chunk: string) {
      lines.push(chunk);
    },
  };
}

function cookieValue(res: { headers: Record<string, unknown> }, name: string): string | undefined {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  for (const c of cookies) {
    const part = String(c).split(";")[0] ?? "";
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return undefined;
}

/** Spy codec: records every decode attempt (owner id + device msg). */
class SpyBodyCodec implements BodyCodec {
  decodeCalls: Array<BodyCodecContext> = [];
  constructor(private readonly inner: BodyCodec) {}
  encode(ctx: BodyCodecContext, plaintext: string): Promise<Uint8Array> {
    return this.inner.encode(ctx, plaintext);
  }
  decode(ctx: BodyCodecContext, ciphertext: Uint8Array): Promise<string> {
    this.decodeCalls.push({ ...ctx });
    return this.inner.decode(ctx, ciphertext);
  }
  reset(): void {
    this.decodeCalls = [];
  }
}

type SessionUser = {
  session: string;
  csrf: string;
  id: string;
  email: string;
  name: string;
  pat: string;
};

describe.skipIf(!migratorOk)("stream sharing tenant-isolation (STH-74)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let bodyCodec: SpyBodyCodec;
  let shares: PgShareRepository;
  let streams: PgStreamRepository;
  let queue: MemoryQueuePublisher;
  let logCapture: LogCapture;

  let alice: SessionUser;
  let bob: SessionUser;
  let carol: SessionUser;
  let dave: SessionUser;

  let streamA: string;
  let streamB: string;
  let aliceDeviceId: string;
  let msgAIds: string[] = [];
  let msgBIds: string[] = [];
  let bobShareId: string;
  let deviceId: string;

  async function headersFor(user: SessionUser): Promise<Record<string, string>> {
    return {
      cookie: `sms_session=${user.session}; sms_csrf=${user.csrf}`,
      "x-csrf-token": user.csrf,
      origin: "http://127.0.0.1:8080",
      "content-type": "application/json",
    };
  }

  async function loginAs(claims: {
    sub: string;
    email: string;
    name: string;
  }): Promise<Omit<SessionUser, "pat">> {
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
    return {
      session,
      csrf,
      id: (me.json() as { id: string }).id,
      email: claims.email,
      name: claims.name,
    };
  }

  async function createPat(user: SessionUser, name: string): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: await headersFor(user),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { token: string }).token;
  }

  async function inviteAndAccept(
    owner: SessionUser,
    grantee: SessionUser,
    streamId: string,
  ): Promise<string> {
    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await headersFor(owner),
      payload: { email: grantee.email },
    });
    expect(invite.statusCode).toBe(201);
    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await headersFor(owner),
    });
    const shareId = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === grantee.email.toLowerCase())!.id;
    const accepted = await app.inject({
      method: "POST",
      url: `/v1/shares/${shareId}/accept`,
      headers: await headersFor(grantee),
    });
    expect(accepted.statusCode).toBe(200);
    return shareId;
  }

  async function seedMessage(opts: {
    ownerId: string;
    deviceId: string;
    deviceMsgId: string;
    body: string;
    receivedAt: Date;
  }): Promise<string> {
    const ciphertext = await bodyCodec.encode(
      {
        ownerId: opts.ownerId,
        deviceId: opts.deviceId,
        deviceMsgId: opts.deviceMsgId,
      },
      opts.body,
    );
    return withOwner(appPool, opts.ownerId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO messages (
           owner_id, device_id, device_msg_id, sender, body_ciphertext,
           received_at, sim_slot, direction
         ) VALUES ($1, $2, $3, '+1555740001', $4, $5, 0, 'inbound')
         RETURNING id`,
        [opts.ownerId, opts.deviceId, opts.deviceMsgId, Buffer.from(ciphertext), opts.receivedAt],
      );
      return rows[0]!.id;
    });
  }

  function expectUniform404(res: { statusCode: number; body: string }, reference: string): void {
    expect(res.statusCode).toBe(404);
    expect(res.body).toBe(reference);
    const parsed = JSON.parse(res.body) as { code: string; status: number };
    expect(parsed.code).toBe("not_found");
    expect(parsed.status).toBe(404);
  }

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();
    queue = new MemoryQueuePublisher();
    shares = new PgShareRepository(appPool);
    streams = new PgStreamRepository(appPool, queue);
    logCapture = createLogCapture();

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-alice-sth74",
        email: "alice-sth74@example.com",
        name: "Alice Owner",
        amr: ["pwd", "otp"],
      },
    });

    const env = {
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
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
      DEVICE_API_PUBLIC_URL: "http://127.0.0.1:8080",
    };

    const config = loadConfig(env);
    const jwtVerifier = createJwtVerifier(config.oidc!, mock.jwksUri);
    const innerCodec = new AesGcmBodyCodec({
      keyWrapper: new MemoryKeyWrapper(),
      userKeys: new PgUserKeyRepository(appPool),
      cache: new DekCache({ ttlMs: 300_000, maxEntries: 100 }),
    });
    bodyCodec = new SpyBodyCodec(innerCodec);

    app = await buildApp(config, {
      pool: appPool,
      queuePublisher: queue,
      bodyCodec,
      loggerDestination: logCapture,
      auth: {
        config: config.oidc,
        jwtVerifier,
        skipDiscovery: false,
      },
    });
    await app.ready();

    const aliceBase = await loginAs({
      sub: "sub-alice-sth74",
      email: "alice-sth74@example.com",
      name: "Alice Owner",
    });
    const bobBase = await loginAs({
      sub: "sub-bob-sth74",
      email: "bob-sth74@example.com",
      name: "Bob Grantee",
    });
    const carolBase = await loginAs({
      sub: "sub-carol-sth74",
      email: "carol-sth74@example.com",
      name: "Carol Other",
    });
    const daveBase = await loginAs({
      sub: "sub-dave-sth74",
      email: "dave-sth74@example.com",
      name: "Dave Stranger",
    });

    alice = { ...aliceBase, pat: "" };
    bob = { ...bobBase, pat: "" };
    carol = { ...carolBase, pat: "" };
    dave = { ...daveBase, pat: "" };

    // Distinct DEKs for owner vs grantee before encrypting.
    await bodyCodec.encode(
      {
        ownerId: alice.id,
        deviceId: "00000000-0000-4000-8000-0000000000d1",
        deviceMsgId: "warmup-a",
      },
      "alice-warmup",
    );
    await bodyCodec.encode(
      {
        ownerId: bob.id,
        deviceId: "00000000-0000-4000-8000-0000000000d2",
        deviceMsgId: "warmup-b",
      },
      "bob-warmup",
    );
    const aliceKey = await admin.query<{ wrapped_dek: Buffer }>(
      `SELECT wrapped_dek FROM user_keys WHERE owner_id = $1 ORDER BY dek_version DESC LIMIT 1`,
      [alice.id],
    );
    const bobKey = await admin.query<{ wrapped_dek: Buffer }>(
      `SELECT wrapped_dek FROM user_keys WHERE owner_id = $1 ORDER BY dek_version DESC LIMIT 1`,
      [bob.id],
    );
    expect(aliceKey.rows[0]?.wrapped_dek.equals(bobKey.rows[0]!.wrapped_dek)).toBe(false);

    alice.pat = await createPat(alice, "alice-pat");
    bob.pat = await createPat(bob, "bob-pat");
    carol.pat = await createPat(carol, "carol-pat");
    dave.pat = await createPat(dave, "dave-pat");

    const createdA = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(alice),
      payload: {
        name: "Stream A",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["OTP"] }],
        ai_prompt: "secret prompt A",
      },
    });
    expect(createdA.statusCode).toBe(201);
    streamA = (createdA.json() as { id: string }).id;

    const createdB = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(alice),
      payload: {
        name: "Stream B",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["BANK"] }],
      },
    });
    expect(createdB.statusCode).toBe(201);
    streamB = (createdB.json() as { id: string }).id;

    aliceDeviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'alice-phone-sth74', '{}'::jsonb, 'active') RETURNING id`,
        [alice.id],
      )
    ).rows[0]!.id;

    deviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'signed-device', '{}'::jsonb, 'active') RETURNING id`,
        [alice.id],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO device_credentials (owner_id, device_id, public_key)
       VALUES ($1, $2, $3)`,
      [alice.id, deviceId, testVector.testPublicKeySpkiB64url],
    );

    msgAIds = [];
    for (let i = 0; i < 3; i += 1) {
      const id = await seedMessage({
        ownerId: alice.id,
        deviceId: aliceDeviceId,
        deviceMsgId: `sth74-a-${i}`,
        body: `${SECRET_BODY}-A-${i}`,
        receivedAt: new Date(Date.UTC(2026, 11, 1, 10, i, 0)),
      });
      msgAIds.push(id);
    }
    msgBIds = [];
    for (let i = 0; i < 2; i += 1) {
      const id = await seedMessage({
        ownerId: alice.id,
        deviceId: aliceDeviceId,
        deviceMsgId: `sth74-b-${i}`,
        body: `BANK-BODY-B-${i}`,
        receivedAt: new Date(Date.UTC(2026, 11, 2, 10, i, 0)),
      });
      msgBIds.push(id);
    }

    await streams.addMemberships({
      ownerId: alice.id,
      streamId: streamA,
      items: msgAIds.map((messageId) => ({
        messageId,
        matchedBy: "rule" as const,
        confidence: null,
        streamVersion: 1,
      })),
    });
    await streams.addMemberships({
      ownerId: alice.id,
      streamId: streamB,
      items: msgBIds.map((messageId) => ({
        messageId,
        matchedBy: "rule" as const,
        confidence: null,
        streamVersion: 1,
      })),
    });

    bobShareId = await inviteAndAccept(alice, bob, streamA);
    bodyCodec.reset();
    logCapture.lines.length = 0;
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  describe("access states → uniform 404 + absent from list", () => {
    it("stranger, other grantee, pending, declined, revoked, expired get identical 404 bodies", async () => {
      // Baseline: dave (stranger) against stream A.
      const strangerGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: await headersFor(dave),
      });
      const strangerMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: await headersFor(dave),
      });
      expect(strangerGet.statusCode).toBe(404);
      expect(strangerMsgs.statusCode).toBe(404);
      const get404 = strangerGet.body;
      const msgs404 = strangerMsgs.body;

      // Other grantee: carol has no share on A.
      const otherGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: await headersFor(carol),
      });
      const otherMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: await headersFor(carol),
      });
      expectUniform404(otherGet, get404);
      expectUniform404(otherMsgs, msgs404);

      // Pending share for carol on a fresh stream C.
      const pendingStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Pending C', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      await admin.query(
        `INSERT INTO stream_shares (
           owner_id, stream_id, invitee_email, grantee_id, status, expires_at
         ) VALUES ($1, $2, $3, $4, 'pending', now() + interval '7 days')`,
        [alice.id, pendingStream, carol.email, carol.id],
      );
      const pendingGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}`,
        headers: await headersFor(carol),
      });
      const pendingMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}/messages`,
        headers: await headersFor(carol),
      });
      // Same path shape as strangerGet but different stream id → instance differs.
      // Compare code/status/detail (enumeration uniformity), and byte-identity for
      // same URL across principals.
      expect(pendingGet.statusCode).toBe(404);
      expect((pendingGet.json() as { code: string }).code).toBe("not_found");
      expect(pendingMsgs.statusCode).toBe(404);
      expect((pendingMsgs.json() as { code: string }).code).toBe("not_found");

      // Same URL, stranger vs carol (pending) → byte-identical.
      const strangerPendingGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}`,
        headers: await headersFor(dave),
      });
      expectUniform404(strangerPendingGet, pendingGet.body);
      const strangerPendingMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}/messages`,
        headers: await headersFor(dave),
      });
      expectUniform404(strangerPendingMsgs, pendingMsgs.body);

      // Declined.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'declined', ended_at = now(), ended_by = $2
         WHERE stream_id = $1 AND grantee_id = $2 AND status = 'pending'`,
        [pendingStream, carol.id],
      );
      const declinedGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}`,
        headers: await headersFor(carol),
      });
      const declinedMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}/messages`,
        headers: await headersFor(carol),
      });
      expectUniform404(declinedGet, pendingGet.body);
      expectUniform404(declinedMsgs, pendingMsgs.body);

      // Expired (stored pending, expires_at past).
      await admin.query(
        `UPDATE stream_shares
         SET status = 'pending', ended_at = NULL, ended_by = NULL,
             expires_at = now() - interval '1 hour'
         WHERE stream_id = $1 AND grantee_id = $2`,
        [pendingStream, carol.id],
      );
      const expiredGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}`,
        headers: await headersFor(carol),
      });
      const expiredMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${pendingStream}/messages`,
        headers: await headersFor(carol),
      });
      expectUniform404(expiredGet, pendingGet.body);
      expectUniform404(expiredMsgs, pendingMsgs.body);

      // Revoked active share: use a throwaway stream so bob's A share stays intact.
      const revokeStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Revoke D', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const revokeShareId = (
        await admin.query<{ id: string }>(
          `INSERT INTO stream_shares (
             owner_id, stream_id, invitee_email, grantee_id, status, expires_at, accepted_at
           ) VALUES ($1, $2, $3, $4, 'active', now() + interval '7 days', now())
           RETURNING id`,
          [alice.id, revokeStream, carol.email, carol.id],
        )
      ).rows[0]!.id;
      await admin.query(
        `UPDATE stream_shares
         SET status = 'revoked', ended_at = now(), ended_by = $2
         WHERE id = $1`,
        [revokeShareId, alice.id],
      );
      const revokedGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${revokeStream}`,
        headers: await headersFor(carol),
      });
      const revokedMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${revokeStream}/messages`,
        headers: await headersFor(carol),
      });
      expect(revokedGet.statusCode).toBe(404);
      expect((revokedGet.json() as { code: string }).code).toBe("not_found");
      expect(revokedMsgs.statusCode).toBe(404);

      // Shared streams absent from non-grantee lists.
      for (const user of [carol, dave]) {
        const list = await app.inject({
          method: "GET",
          url: "/v1/streams",
          headers: await headersFor(user),
        });
        expect(list.statusCode).toBe(200);
        const ids = (list.json() as { streams: Array<{ id: string }> }).streams.map((s) => s.id);
        expect(ids).not.toContain(streamA);
        expect(ids).not.toContain(streamB);
        expect(ids).not.toContain(pendingStream);
        expect(ids).not.toContain(revokeStream);
      }
    });
  });

  describe("cross-stream and inbox isolation", () => {
    it("share on stream A cannot read stream B; GET /v1/messages never returns shared msgs", async () => {
      const getB = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamB}`,
        headers: await headersFor(bob),
      });
      expect(getB.statusCode).toBe(404);
      expect((getB.json() as { code: string }).code).toBe("not_found");

      bodyCodec.reset();
      const msgsB = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamB}/messages`,
        headers: await headersFor(bob),
      });
      expect(msgsB.statusCode).toBe(404);
      expect(bodyCodec.decodeCalls).toHaveLength(0);

      // DB: shared_stream_page for stream B as bob → null.
      const pageB = await shares.pageMessages({
        viewerId: bob.id,
        streamId: streamB,
        limit: 10,
        order: "received_at",
      });
      expect(pageB.messages).toBeNull();

      const inbox = await app.inject({
        method: "GET",
        url: "/v1/messages",
        headers: await headersFor(bob),
      });
      expect(inbox.statusCode).toBe(200);
      const inboxIds = (
        inbox.json() as { messages: Array<{ id: string; body: string }> }
      ).messages.map((m) => m.id);
      expect(inboxIds).not.toEqual(expect.arrayContaining(msgAIds));
      expect(inboxIds).not.toEqual(expect.arrayContaining(msgBIds));

      const patInbox = await app.inject({
        method: "GET",
        url: "/v1/messages",
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(patInbox.statusCode).toBe(200);
      const patIds = (patInbox.json() as { messages: Array<{ id: string }> }).messages.map(
        (m) => m.id,
      );
      expect(patIds).not.toEqual(expect.arrayContaining(msgAIds));
    });
  });

  describe("stale cursor after revoke / decline / expiry / stream delete", () => {
    it("returns uniform 404 for a previously valid cursor", async () => {
      // Fresh stream with enough messages for a cursor, shared with carol.
      const cursorStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Cursor E', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const cursorMsgIds: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const id = await seedMessage({
          ownerId: alice.id,
          deviceId: aliceDeviceId,
          deviceMsgId: `sth74-cur-${i}`,
          body: `cursor-${i}`,
          receivedAt: new Date(Date.UTC(2026, 11, 3, 10, i, 0)),
        });
        cursorMsgIds.push(id);
      }
      await streams.addMemberships({
        ownerId: alice.id,
        streamId: cursorStream,
        items: cursorMsgIds.map((messageId) => ({
          messageId,
          matchedBy: "rule" as const,
          confidence: null,
          streamVersion: 1,
        })),
      });
      const shareId = (
        await admin.query<{ id: string }>(
          `INSERT INTO stream_shares (
             owner_id, stream_id, invitee_email, grantee_id, status, expires_at, accepted_at
           ) VALUES ($1, $2, $3, $4, 'active', now() + interval '7 days', now())
           RETURNING id`,
          [alice.id, cursorStream, carol.email, carol.id],
        )
      ).rows[0]!.id;

      const page = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?limit=1`,
        headers: await headersFor(carol),
      });
      expect(page.statusCode).toBe(200);
      const cursor = (page.json() as { next_cursor: string | null }).next_cursor;
      expect(cursor).toBeTruthy();
      const baseline404 = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?cursor=${encodeURIComponent("dead")}`,
        headers: await headersFor(dave),
      });
      // dave never had access — use a known-good 404 on the same path without bogus cursor:
      const dave404 = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages`,
        headers: await headersFor(dave),
      });
      expect(dave404.statusCode).toBe(404);
      void baseline404;

      // Revoke → stale cursor 404 byte-identical to stranger 404 (same path, no query).
      await admin.query(
        `UPDATE stream_shares
         SET status = 'revoked', ended_at = now(), ended_by = $2 WHERE id = $1`,
        [shareId, alice.id],
      );
      const afterRevoke = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?cursor=${encodeURIComponent(cursor!)}`,
        headers: await headersFor(carol),
      });
      expect(afterRevoke.statusCode).toBe(404);
      expect((afterRevoke.json() as { code: string }).code).toBe("not_found");
      // instance strips query → same as dave404
      expect(afterRevoke.body).toBe(dave404.body);

      // Decline path: re-invite active then decline via status.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'active', ended_at = NULL, ended_by = NULL, accepted_at = now(),
             expires_at = now() + interval '7 days'
         WHERE id = $1`,
        [shareId],
      );
      const page2 = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?limit=1`,
        headers: await headersFor(carol),
      });
      const cursor2 = (page2.json() as { next_cursor: string | null }).next_cursor;
      await admin.query(
        `UPDATE stream_shares
         SET status = 'declined', ended_at = now(), ended_by = $2 WHERE id = $1`,
        [shareId, carol.id],
      );
      const afterDecline = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?cursor=${encodeURIComponent(cursor2!)}`,
        headers: await headersFor(carol),
      });
      expectUniform404(afterDecline, dave404.body);

      // Expiry.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'pending', ended_at = NULL, ended_by = NULL,
             expires_at = now() - interval '1 day', accepted_at = NULL
         WHERE id = $1`,
        [shareId],
      );
      // Can't get a fresh cursor while expired; reuse cursor2 with expired share.
      const afterExpiry = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?cursor=${encodeURIComponent(cursor2!)}`,
        headers: await headersFor(carol),
      });
      expectUniform404(afterExpiry, dave404.body);

      // Stream delete cascade.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'active', ended_at = NULL, ended_by = NULL, accepted_at = now(),
             expires_at = now() + interval '7 days', grantee_id = $2
         WHERE id = $1`,
        [shareId, carol.id],
      );
      const page3 = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?limit=1`,
        headers: await headersFor(carol),
      });
      expect(page3.statusCode).toBe(200);
      const cursor3 = (page3.json() as { next_cursor: string | null }).next_cursor;
      const del = await app.inject({
        method: "DELETE",
        url: `/v1/streams/${cursorStream}`,
        headers: await headersFor(alice),
      });
      expect(del.statusCode).toBe(204);
      const { rows: shareRows } = await admin.query(`SELECT 1 FROM stream_shares WHERE id = $1`, [
        shareId,
      ]);
      expect(shareRows).toHaveLength(0);
      const afterDelete = await app.inject({
        method: "GET",
        url: `/v1/streams/${cursorStream}/messages?cursor=${encodeURIComponent(cursor3!)}`,
        headers: await headersFor(carol),
      });
      expect(afterDelete.statusCode).toBe(404);
      expect((afterDelete.json() as { code: string }).code).toBe("not_found");
    });
  });

  describe("viewer spoofing", () => {
    it("viewer id cannot be spoofed via header, query, or body", async () => {
      bodyCodec.reset();
      const spoofHeaders = {
        ...(await headersFor(dave)),
        "x-owner-id": alice.id,
        "x-viewer-id": bob.id,
        "x-user-id": bob.id,
        "x-grantee-id": bob.id,
      };
      const get = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}?owner_id=${alice.id}&viewer_id=${bob.id}&grantee_id=${bob.id}`,
        headers: spoofHeaders,
      });
      expect(get.statusCode).toBe(404);

      const msgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages?viewer_id=${bob.id}`,
        headers: spoofHeaders,
      });
      expect(msgs.statusCode).toBe(404);
      expect(bodyCodec.decodeCalls).toHaveLength(0);

      // DB-level: calling pageMessages as dave never returns alice's rows.
      const page = await shares.pageMessages({
        viewerId: dave.id,
        streamId: streamA,
        limit: 10,
        order: "received_at",
      });
      expect(page.messages).toBeNull();

      // Bob still works without spoof — proves stream is readable when viewer is real.
      const bobOk = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: await headersFor(bob),
      });
      expect(bobOk.statusCode).toBe(200);
    });
  });

  describe("device and foreign bearer credentials", () => {
    it("device-signed requests and another owner's bearer are refused", async () => {
      const signed = signDeviceRequest({
        method: "GET",
        path: `/v1/streams/${streamA}`,
        host: "127.0.0.1:8080",
        deviceId,
      });
      const deviceRes = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: signed.headers,
      });
      expect(deviceRes.statusCode).toBe(401);
      expect((deviceRes.json() as { code: string }).code).toBe("unauthorized");

      const deviceMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: signDeviceRequest({
          method: "GET",
          path: `/v1/streams/${streamA}/messages`,
          host: "127.0.0.1:8080",
          deviceId,
        }).headers,
      });
      expect(deviceMsgs.statusCode).toBe(401);

      // Alice's PAT cannot act as bob; dave's PAT cannot read bob's shared stream.
      const foreignPat = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: { authorization: `Bearer ${dave.pat}` },
      });
      expect(foreignPat.statusCode).toBe(404);
      expect((foreignPat.json() as { code: string }).code).toBe("not_found");

      // Alice PAT (owner) can read her own stream — proves PAT auth works.
      const ownerPat = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: { authorization: `Bearer ${alice.pat}` },
      });
      expect(ownerPat.statusCode).toBe(200);
      expect((ownerPat.json() as { shared: boolean }).shared).toBe(false);
    });
  });

  describe("enumeration uniformity", () => {
    it("invite 201 looks the same for existing account, unknown email, and grantee alias", async () => {
      await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
        `share_invite:${alice.id}`,
      ]);
      const enumStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Enum F', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const headers = await headersFor(alice);

      const unknown = await app.inject({
        method: "POST",
        url: `/v1/streams/${enumStream}/shares`,
        headers,
        payload: { email: "Brand.New.Unknown.sth74@Example.com" },
      });
      expect(unknown.statusCode).toBe(201);
      const unknownBody = unknown.json() as Record<string, unknown>;
      expect(unknownBody).not.toHaveProperty("id");
      expect(unknownBody).not.toHaveProperty("grantee_id");

      const known = await app.inject({
        method: "POST",
        url: `/v1/streams/${enumStream}/shares`,
        headers,
        payload: { email: "Dave-sth74@Example.com" },
      });
      expect(known.statusCode).toBe(201);
      const knownBody = known.json() as Record<string, unknown>;
      expect(knownBody).not.toHaveProperty("id");
      expect(knownBody).not.toHaveProperty("grantee_id");

      // Shape parity (timestamps differ per request; status/fields match).
      expect(Object.keys(knownBody).sort()).toEqual(Object.keys(unknownBody).sort());
      expect(knownBody.status).toBe("pending");
      expect(unknownBody.status).toBe("pending");
      expect(knownBody.accepted_at).toBeNull();
      expect(unknownBody.accepted_at).toBeNull();

      // Accept dave, rename email → alias invite must still be uniform 201.
      const listed = await app.inject({
        method: "GET",
        url: `/v1/streams/${enumStream}/shares`,
        headers,
      });
      const daveShare = (
        listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
      ).shares.find((s) => s.invitee_email === "dave-sth74@example.com");
      expect(daveShare).toBeDefined();
      await withOwner(appPool, alice.id, async (client) => {
        await client.query(
          `UPDATE stream_shares
           SET status = 'active', accepted_at = now(), grantee_id = $2
           WHERE id = $1`,
          [daveShare!.id, dave.id],
        );
      });
      await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [
        "dave-renamed-sth74@example.com",
        dave.id,
      ]);
      const alias = await app.inject({
        method: "POST",
        url: `/v1/streams/${enumStream}/shares`,
        headers,
        payload: { email: "Dave-Renamed-sth74@Example.com" },
      });
      expect(alias.statusCode).toBe(201);
      const aliasBody = alias.json() as Record<string, unknown>;
      expect(aliasBody).not.toHaveProperty("id");
      expect(Object.keys(aliasBody).sort()).toEqual(Object.keys(unknownBody).sort());
      expect(aliasBody.status).toBe("pending");
      // Restore dave email for later tests.
      await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [dave.email, dave.id]);
    });
  });

  describe("invite rate limits and caps", () => {
    it("enforces per-stream, pending-owner, and hourly invite caps with 429", async () => {
      expect(MAX_SHARES_PER_STREAM).toBe(10);
      expect(MAX_PENDING_SHARES_PER_OWNER).toBe(25);
      expect(SHARE_INVITES_PER_HOUR).toBe(20);
      expect(SHARE_READS_PER_MINUTE).toBe(120);

      const headers = await headersFor(alice);
      await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
        `share_invite:${alice.id}`,
      ]);
      // Keep bob's active share on stream A; end every other live invite so caps are isolated.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'revoked', ended_at = now()
         WHERE owner_id = $1 AND status IN ('pending', 'active') AND id <> $2`,
        [alice.id, bobShareId],
      );

      const capStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Cap G', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      for (let i = 0; i < 10; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: `/v1/streams/${capStream}/shares`,
          headers,
          payload: { email: `cap-g-${i}@example.com` },
        });
        expect(res.statusCode, `cap ${i}`).toBe(201);
      }
      const overflow = await app.inject({
        method: "POST",
        url: `/v1/streams/${capStream}/shares`,
        headers,
        payload: { email: "cap-g-overflow@example.com" },
      });
      expect(overflow.statusCode).toBe(429);
      expect((overflow.json() as { code: string }).code).toBe("share_limit_per_stream");
      expect(overflow.statusCode).not.toBe(500);

      // Pending-per-owner: seed 25 pending via SQL, then one HTTP invite → 429.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'revoked', ended_at = now()
         WHERE owner_id = $1 AND status = 'pending'`,
        [alice.id],
      );
      await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
        `share_invite:${alice.id}`,
      ]);
      const pendingStreams: string[] = [];
      for (let s = 0; s < 3; s += 1) {
        pendingStreams.push(
          (
            await admin.query<{ id: string }>(
              `INSERT INTO streams (owner_id, name, mode) VALUES ($1, $2, 'rules')
               RETURNING id`,
              [alice.id, `Pending cap ${s}`],
            )
          ).rows[0]!.id,
        );
      }
      let pendingCreated = 0;
      for (const sid of pendingStreams) {
        for (let i = 0; i < 10 && pendingCreated < 25; i += 1) {
          await admin.query(
            `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status, expires_at)
             VALUES ($1, $2, $3, 'pending', now() + interval '7 days')`,
            [alice.id, sid, `pending-seed-sth74-${pendingCreated}@example.com`],
          );
          pendingCreated += 1;
        }
      }
      expect(pendingCreated).toBe(25);
      const pendingOverflow = await app.inject({
        method: "POST",
        url: `/v1/streams/${pendingStreams[2]}/shares`,
        headers,
        payload: { email: "pending-overflow-sth74@example.com" },
      });
      expect(pendingOverflow.statusCode).toBe(429);
      expect((pendingOverflow.json() as { code: string; detail?: string }).code).toBe(
        "share_limit_pending_owner",
      );
      expect((pendingOverflow.json() as { detail?: string }).detail).toMatch(/pending/i);

      // Hourly: clear pending, burn 20 invites, 21st → 429.
      await admin.query(
        `UPDATE stream_shares
         SET status = 'revoked', ended_at = now()
         WHERE owner_id = $1 AND status = 'pending'`,
        [alice.id],
      );
      await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
        `share_invite:${alice.id}`,
      ]);
      const hourlyStreams: string[] = [];
      for (let s = 0; s < 3; s += 1) {
        hourlyStreams.push(
          (
            await admin.query<{ id: string }>(
              `INSERT INTO streams (owner_id, name, mode) VALUES ($1, $2, 'rules')
               RETURNING id`,
              [alice.id, `Hourly cap ${s}`],
            )
          ).rows[0]!.id,
        );
      }
      for (let i = 0; i < 20; i += 1) {
        const sid = hourlyStreams[Math.floor(i / 10)]!;
        const res = await app.inject({
          method: "POST",
          url: `/v1/streams/${sid}/shares`,
          headers,
          payload: { email: `hourly-sth74-${i}@example.com` },
        });
        expect(res.statusCode, `hourly ${i}`).toBe(201);
      }
      const hourlyOverflow = await app.inject({
        method: "POST",
        url: `/v1/streams/${hourlyStreams[2]}/shares`,
        headers,
        payload: { email: "hourly-overflow-sth74@example.com" },
      });
      expect(hourlyOverflow.statusCode).toBe(429);
      expect((hourlyOverflow.json() as { code: string; detail?: string }).code).toBe(
        "invite_rate_limited",
      );
      expect((hourlyOverflow.json() as { detail?: string }).detail).toMatch(/invite rate/i);
      const retryAfter = hourlyOverflow.headers["retry-after"];
      expect(retryAfter).toBeDefined();
      expect(Number(retryAfter)).toBeGreaterThan(0);
    });
  });

  describe("audit completeness", () => {
    it("writes share.invite/accept/read/revoke lifecycle rows; one share.read per page", async () => {
      const auditStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Audit H', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const mId = await seedMessage({
        ownerId: alice.id,
        deviceId: aliceDeviceId,
        deviceMsgId: "sth74-audit-1",
        body: "audit-body",
        receivedAt: new Date(Date.UTC(2026, 11, 4, 10, 0, 0)),
      });
      await streams.addMemberships({
        ownerId: alice.id,
        streamId: auditStream,
        items: [
          {
            messageId: mId,
            matchedBy: "rule",
            confidence: null,
            streamVersion: 1,
          },
        ],
      });

      await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
        `share_invite:${alice.id}`,
      ]);
      const invite = await app.inject({
        method: "POST",
        url: `/v1/streams/${auditStream}/shares`,
        headers: await headersFor(alice),
        payload: { email: carol.email },
      });
      expect(invite.statusCode).toBe(201);
      const listed = await app.inject({
        method: "GET",
        url: `/v1/streams/${auditStream}/shares`,
        headers: await headersFor(alice),
      });
      const shareId = (
        listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
      ).shares.find((s) => s.invitee_email === carol.email)!.id;

      const accept = await app.inject({
        method: "POST",
        url: `/v1/shares/${shareId}/accept`,
        headers: await headersFor(carol),
      });
      expect(accept.statusCode).toBe(200);

      const beforeReads = await admin.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_log
         WHERE owner_id = $1 AND stream_id = $2 AND action = 'share.read'`,
        [alice.id, auditStream],
      );
      const before = Number(beforeReads.rows[0]!.n);

      const page1 = await app.inject({
        method: "GET",
        url: `/v1/streams/${auditStream}/messages`,
        headers: await headersFor(carol),
      });
      expect(page1.statusCode).toBe(200);
      const page2 = await app.inject({
        method: "GET",
        url: `/v1/streams/${auditStream}/messages`,
        headers: { authorization: `Bearer ${carol.pat}` },
      });
      expect(page2.statusCode).toBe(200);

      const afterReads = await admin.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_log
         WHERE owner_id = $1 AND stream_id = $2 AND action = 'share.read'`,
        [alice.id, auditStream],
      );
      expect(Number(afterReads.rows[0]!.n)).toBe(before + 2);

      const revoke = await app.inject({
        method: "DELETE",
        url: `/v1/streams/${auditStream}/shares/${shareId}`,
        headers: await headersFor(alice),
      });
      expect(revoke.statusCode).toBe(204);

      const { rows: actions } = await admin.query<{ action: string }>(
        `SELECT action FROM audit_log
         WHERE owner_id = $1 AND stream_id = $2
           AND action IN ('share.invite','share.accept','share.revoke','share.read')
         ORDER BY at ASC`,
        [alice.id, auditStream],
      );
      const actionNames = actions.map((r) => r.action);
      expect(actionNames).toEqual(
        expect.arrayContaining(["share.invite", "share.accept", "share.read", "share.revoke"]),
      );
      // No bodies or emails in action column.
      for (const row of actions) {
        expect(row.action).not.toContain("@");
        expect(row.action).not.toContain(SECRET_BODY);
      }
    });
  });

  describe("cascades (stream delete + DeleteUserData)", () => {
    it("deleting a stream removes its shares", async () => {
      const s = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Cascade I', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const shareId = (
        await admin.query<{ id: string }>(
          `INSERT INTO stream_shares (
             owner_id, stream_id, invitee_email, grantee_id, status, expires_at, accepted_at
           ) VALUES ($1, $2, $3, $4, 'active', now() + interval '7 days', now())
           RETURNING id`,
          [alice.id, s, bob.email, bob.id],
        )
      ).rows[0]!.id;
      const del = await app.inject({
        method: "DELETE",
        url: `/v1/streams/${s}`,
        headers: await headersFor(alice),
      });
      expect(del.statusCode).toBe(204);
      const { rows } = await admin.query(`SELECT 1 FROM stream_shares WHERE id = $1`, [shareId]);
      expect(rows).toHaveLength(0);
      const get = await app.inject({
        method: "GET",
        url: `/v1/streams/${s}`,
        headers: await headersFor(bob),
      });
      expect(get.statusCode).toBe(404);
    });

    it("DeleteUserData for owner then grantee leaves the other side with 404", async () => {
      // Owner side: create isolated owner + grantee, share, wipe owner.
      const ownerWipe = (
        await admin.query<{ id: string }>(
          `INSERT INTO users (email, display_name, mfa_enrolled)
           VALUES ('owner-wipe-sth74@example.com', 'OwnerWipe', true) RETURNING id`,
        )
      ).rows[0]!.id;
      await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [ownerWipe]);
      const granteeKeep = bob.id;
      const wipeStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Wipe J', 'rules')
           RETURNING id`,
          [ownerWipe],
        )
      ).rows[0]!.id;
      await admin.query(
        `INSERT INTO stream_shares (
           owner_id, stream_id, invitee_email, grantee_id, status, expires_at, accepted_at
         ) VALUES ($1, $2, $3, $4, 'active', now() + interval '7 days', now())`,
        [ownerWipe, wipeStream, bob.email, granteeKeep],
      );
      // Seed a DEK so DeleteUserData has keys to remove.
      await bodyCodec.encode(
        {
          ownerId: ownerWipe,
          deviceId: "00000000-0000-4000-8000-0000000000w1",
          deviceMsgId: "wipe",
        },
        "wipe-warmup",
      );

      const shred = new DeleteUserData({
        userKeys: new PgUserKeyRepository(appPool),
        users: new PgUserRepository(appPool),
      });
      const wiped = await shred.execute(ownerWipe);
      expect(wiped.userDeleted).toBe(true);
      const { rows: shareGone } = await admin.query(
        `SELECT 1 FROM stream_shares WHERE stream_id = $1`,
        [wipeStream],
      );
      expect(shareGone).toHaveLength(0);
      const afterOwnerWipe = await app.inject({
        method: "GET",
        url: `/v1/streams/${wipeStream}`,
        headers: await headersFor(bob),
      });
      expect(afterOwnerWipe.statusCode).toBe(404);

      // Grantee side: share streamA-like stream from alice to a disposable grantee, wipe grantee.
      const granteeWipe = (
        await admin.query<{ id: string }>(
          `INSERT INTO users (email, display_name, mfa_enrolled)
           VALUES ('grantee-wipe-sth74@example.com', 'GranteeWipe', true) RETURNING id`,
        )
      ).rows[0]!.id;
      await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [granteeWipe]);
      const gStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Wipe K', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const gShare = (
        await admin.query<{ id: string }>(
          `INSERT INTO stream_shares (
             owner_id, stream_id, invitee_email, grantee_id, status, expires_at, accepted_at
           ) VALUES ($1, $2, 'grantee-wipe-sth74@example.com', $3, 'active',
                     now() + interval '7 days', now())
           RETURNING id`,
          [alice.id, gStream, granteeWipe],
        )
      ).rows[0]!.id;
      await bodyCodec.encode(
        {
          ownerId: granteeWipe,
          deviceId: "00000000-0000-4000-8000-0000000000w2",
          deviceMsgId: "wipe-g",
        },
        "grantee-warmup",
      );
      const wipedG = await shred.execute(granteeWipe);
      expect(wipedG.userDeleted).toBe(true);
      const { rows: gShareGone } = await admin.query(`SELECT 1 FROM stream_shares WHERE id = $1`, [
        gShare,
      ]);
      expect(gShareGone).toHaveLength(0);
      // Owner still sees the stream; share is gone.
      const ownerGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${gStream}`,
        headers: await headersFor(alice),
      });
      expect(ownerGet.statusCode).toBe(200);
      const ownerShares = await app.inject({
        method: "GET",
        url: `/v1/streams/${gStream}/shares`,
        headers: await headersFor(alice),
      });
      expect(
        (ownerShares.json() as { shares: Array<{ id: string }> }).shares.some(
          (s) => s.id === gShare,
        ),
      ).toBe(false);
    });
  });

  describe("logging hygiene", () => {
    it("logs contain no message bodies or invite emails", async () => {
      logCapture.lines.length = 0;
      await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
        `share_invite:${alice.id}`,
      ]);
      const logStream = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Log L', 'rules')
           RETURNING id`,
          [alice.id],
        )
      ).rows[0]!.id;
      const invite = await app.inject({
        method: "POST",
        url: `/v1/streams/${logStream}/shares`,
        headers: await headersFor(alice),
        payload: { email: SECRET_EMAIL },
      });
      expect(invite.statusCode).toBe(201);

      // Active bob share on stream A — read messages (bodies in response, not logs).
      const read = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: await headersFor(bob),
      });
      expect(read.statusCode).toBe(200);
      expect(
        (read.json() as { messages: Array<{ body: string }> }).messages.some((m) =>
          m.body.includes(SECRET_BODY),
        ),
      ).toBe(true);

      const joined = logCapture.lines.join("");
      expect(joined).not.toContain(SECRET_BODY);
      expect(joined).not.toContain(SECRET_EMAIL);
      expect(joined.toLowerCase()).not.toContain(SECRET_EMAIL.toLowerCase());
    });
  });

  describe("decryption uses owner key only after share check", () => {
    it("decrypts with owner's DEK for allowed rows and skips decode on denied reads", async () => {
      bodyCodec.reset();
      const ok = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: await headersFor(bob),
      });
      expect(ok.statusCode).toBe(200);
      expect(bodyCodec.decodeCalls.length).toBeGreaterThan(0);
      for (const call of bodyCodec.decodeCalls) {
        expect(call.ownerId).toBe(alice.id);
        expect(call.ownerId).not.toBe(bob.id);
      }
      const allowedDecodeCount = bodyCodec.decodeCalls.length;

      bodyCodec.reset();
      const denied = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamB}/messages`,
        headers: await headersFor(bob),
      });
      expect(denied.statusCode).toBe(404);
      expect(bodyCodec.decodeCalls).toHaveLength(0);

      bodyCodec.reset();
      const stranger = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: await headersFor(dave),
      });
      expect(stranger.statusCode).toBe(404);
      expect(bodyCodec.decodeCalls).toHaveLength(0);

      // Grantee cannot load owner's wrapped DEK via RLS.
      await withOwner(appPool, bob.id, async (client) => {
        const { rows } = await client.query(`SELECT 1 FROM user_keys WHERE owner_id = $1`, [
          alice.id,
        ]);
        expect(rows).toHaveLength(0);
      });

      expect(allowedDecodeCount).toBe(msgAIds.length);
    });
  });

  describe("PAT access paths (also stands in for future MCP/agent keys)", () => {
    // MCP (STH-34) and stream-scoped agent keys (STH-26/27) do not exist yet.
    // Cover them at the REST layer they will call: grantee PAT on stream reads.
    it("grantee PAT can list/read shared streams and loses access after revoke", async () => {
      const list = await app.inject({
        method: "GET",
        url: "/v1/streams",
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(list.statusCode).toBe(200);
      const shared = (
        list.json() as { streams: Array<{ id: string; shared: boolean }> }
      ).streams.find((s) => s.id === streamA);
      expect(shared?.shared).toBe(true);

      const get = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(get.statusCode).toBe(200);

      const msgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(msgs.statusCode).toBe(200);

      const revoke = await app.inject({
        method: "DELETE",
        url: `/v1/streams/${streamA}/shares/${bobShareId}`,
        headers: await headersFor(alice),
      });
      expect(revoke.statusCode).toBe(204);

      const afterGet = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}`,
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(afterGet.statusCode).toBe(404);
      const afterMsgs = await app.inject({
        method: "GET",
        url: `/v1/streams/${streamA}/messages`,
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(afterMsgs.statusCode).toBe(404);
      const afterList = await app.inject({
        method: "GET",
        url: "/v1/streams",
        headers: { authorization: `Bearer ${bob.pat}` },
      });
      expect(
        (afterList.json() as { streams: Array<{ id: string }> }).streams.some(
          (s) => s.id === streamA,
        ),
      ).toBe(false);

      // Re-share so later suites / local re-runs that depend on bobShareId stay usable.
      bobShareId = await inviteAndAccept(alice, bob, streamA);
    });

    it("grantee PAT gets 403 on share management, accept/decline/leave, and writes", async () => {
      const pat = { authorization: `Bearer ${bob.pat}`, "content-type": "application/json" };
      const cases: Array<{ method: string; url: string; payload?: object }> = [
        { method: "GET", url: `/v1/streams/${streamA}/shares` },
        {
          method: "POST",
          url: `/v1/streams/${streamA}/shares`,
          payload: { email: "x@example.com" },
        },
        { method: "DELETE", url: `/v1/streams/${streamA}/shares/${bobShareId}` },
        { method: "GET", url: "/v1/shares/incoming" },
        { method: "POST", url: `/v1/shares/${bobShareId}/accept` },
        { method: "POST", url: `/v1/shares/${bobShareId}/decline` },
        { method: "DELETE", url: `/v1/shares/${bobShareId}` },
        {
          method: "POST",
          url: "/v1/streams",
          payload: { name: "nope", mode: "rules", rules_json: [] },
        },
        { method: "PATCH", url: `/v1/streams/${streamA}`, payload: { name: "nope" } },
        { method: "DELETE", url: `/v1/streams/${streamA}` },
      ];
      for (const c of cases) {
        const res = await app.inject({
          method: c.method,
          url: c.url,
          headers: pat,
          ...(c.payload ? { payload: c.payload } : {}),
        });
        expect(res.statusCode, `${c.method} ${c.url}`).toBe(403);
        expect((res.json() as { code: string }).code, `${c.method} ${c.url}`).toBe("forbidden");
        expect(res.statusCode).not.toBe(500);
      }
    });
  });

  describe("STH-106 merged stream list limit", () => {
    it("own+shared response length equals limit with own-first order", async () => {
      const ownIds: string[] = [];
      for (const [name, createdAt] of [
        ["Bob own older", "2026-01-01T00:00:00.000Z"],
        ["Bob own newer", "2026-01-02T00:00:00.000Z"],
      ] as const) {
        const created = await app.inject({
          method: "POST",
          url: "/v1/streams",
          headers: await headersFor(bob),
          payload: {
            name,
            mode: "rules",
            rules_json: [{ type: "body_keyword", match: "any", keywords: ["X"] }],
          },
        });
        expect(created.statusCode).toBe(201);
        const id = (created.json() as { id: string }).id;
        ownIds.push(id);
        await admin.query(`UPDATE streams SET created_at = $2::timestamptz WHERE id = $1`, [
          id,
          createdAt,
        ]);
      }
      const [ownOlderId, ownNewerId] = ownIds;

      const limited = await app.inject({
        method: "GET",
        url: "/v1/streams?limit=2",
        headers: await headersFor(bob),
      });
      expect(limited.statusCode).toBe(200);
      const limitedBody = limited.json() as {
        streams: Array<{ id: string; shared: boolean; name: string }>;
        limit: number;
      };
      expect(limitedBody.limit).toBe(2);
      expect(limitedBody.streams).toHaveLength(2);
      expect(limitedBody.streams.map((s) => ({ id: s.id, shared: s.shared }))).toEqual([
        { id: ownNewerId, shared: false },
        { id: ownOlderId, shared: false },
      ]);

      const wider = await app.inject({
        method: "GET",
        url: "/v1/streams?limit=3",
        headers: await headersFor(bob),
      });
      expect(wider.statusCode).toBe(200);
      const widerBody = wider.json() as {
        streams: Array<{ id: string; shared: boolean }>;
      };
      expect(widerBody.streams).toHaveLength(3);
      expect(widerBody.streams[0]).toMatchObject({ id: ownNewerId, shared: false });
      expect(widerBody.streams[1]).toMatchObject({ id: ownOlderId, shared: false });
      expect(widerBody.streams[2]).toMatchObject({ id: streamA, shared: true });
    });
  });

  describe("SECURITY DEFINER function isolation (DB)", () => {
    it("share_list_incoming / shared_stream_list / page / respond / leave / claim honor viewer", async () => {
      const incomingBob = await shares.listIncoming({ viewerId: bob.id });
      expect(incomingBob.some((s) => s.streamId === streamA)).toBe(true);
      const incomingDave = await shares.listIncoming({ viewerId: dave.id });
      expect(incomingDave.some((s) => s.streamId === streamA)).toBe(false);

      const sharedBob = await shares.listSharedStreams(bob.id);
      expect(sharedBob.some((s) => s.streamId === streamA)).toBe(true);
      const sharedDave = await shares.listSharedStreams(dave.id);
      expect(sharedDave.some((s) => s.streamId === streamA)).toBe(false);

      const pageBob = await shares.pageMessages({
        viewerId: bob.id,
        streamId: streamA,
        limit: 10,
        order: "received_at",
      });
      expect(pageBob.messages).not.toBeNull();
      expect(pageBob.messages!.every((m) => m.ownerId === alice.id)).toBe(true);
      expect(pageBob.messages!.some((m) => msgBIds.includes(m.id))).toBe(false);

      const pageDave = await shares.pageMessages({
        viewerId: dave.id,
        streamId: streamA,
        limit: 10,
        order: "received_at",
      });
      expect(pageDave.messages).toBeNull();

      await expect(
        shares.respond({ viewerId: dave.id, shareId: bobShareId, accept: true }),
      ).resolves.toBeNull();
      await expect(shares.leave({ viewerId: dave.id, shareId: bobShareId })).resolves.toBeNull();

      const claimed = await shares.claimPending({
        viewerId: dave.id,
        accountEmail: "nobody-pending-sth74@example.com",
      });
      expect(claimed).toEqual([]);
    });
  });

  describe("RLS stream_shares owner isolation", () => {
    it("with bob set, stream_shares never returns alice-owned rows via direct SELECT", async () => {
      await withOwner(appPool, bob.id, async (client) => {
        const { rows } = await client.query<{ owner_id: string }>(
          `SELECT owner_id FROM stream_shares`,
        );
        for (const row of rows) {
          expect(row.owner_id).toBe(bob.id);
          expect(row.owner_id).not.toBe(alice.id);
        }
      });
    });
  });
});
