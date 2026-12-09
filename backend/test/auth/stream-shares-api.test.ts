import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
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

type InviteBody = {
  stream_id: string;
  invitee_email: string;
  status: string;
  invited_at: string;
  expires_at: string;
  accepted_at: null;
  ended_at: null;
  last_read_at: null;
};

/** Compare invite 201 bodies after normalising request-derived timestamps. */
function normalizeInviteBody(body: InviteBody): Omit<InviteBody, "invited_at" | "expires_at"> & {
  invited_at: "NOW";
  expires_at: "PLUS_14D";
} {
  const invited = Date.parse(body.invited_at);
  const expires = Date.parse(body.expires_at);
  expect(Number.isFinite(invited)).toBe(true);
  expect(Number.isFinite(expires)).toBe(true);
  expect(expires - invited).toBe(14 * 24 * 60 * 60 * 1000);
  return {
    stream_id: body.stream_id,
    invitee_email: body.invitee_email,
    status: body.status,
    invited_at: "NOW",
    expires_at: "PLUS_14D",
    accepted_at: body.accepted_at,
    ended_at: body.ended_at,
    last_read_at: body.last_read_at,
  };
}

describe.skipIf(!migratorOk)("stream shares owner API (STH-70)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let userApi: OpenApiDoc;
  let aliceSession: string;
  let aliceCsrf: string;
  let aliceId: string;
  let bobId: string;
  let streamId: string;
  let patSecret: string;

  async function sessionHeaders() {
    return {
      cookie: `sms_session=${aliceSession}; sms_csrf=${aliceCsrf}`,
      "x-csrf-token": aliceCsrf,
      origin: "http://127.0.0.1:8080",
      "content-type": "application/json",
    };
  }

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
        sub: "sub-alice-shares",
        email: "alice-shares@example.com",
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

    bobId = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email) VALUES ('bob-shares@example.com') RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [bobId]);

    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await sessionHeaders(),
      payload: {
        name: "Shared banks",
        mode: "rules",
        rules_json: [{ type: "sender_equals", value: "__inert__" }],
      },
    });
    expect(created.statusCode).toBe(201);
    streamId = (created.json() as { id: string }).id;

    const pat = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: await sessionHeaders(),
      payload: { name: "share-pat" },
    });
    expect(pat.statusCode).toBe(201);
    patSecret = (pat.json() as { token: string }).token;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  it("uniform 201; GET list growth is identical for unknown and grantee-alias emails (STH-85)", async () => {
    const headers = await sessionHeaders();
    const fresh = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "Brand.New.Unknown@Example.com" },
    });
    expect(fresh.statusCode).toBe(201);
    expectOpenApiResponse(userApi, "/v1/streams/{id}/shares", "post", fresh, {
      status: 201,
      contentType: "application/json",
    });
    const freshBody = fresh.json() as InviteBody;
    expect(freshBody).not.toHaveProperty("id");
    expect(Buffer.from(fresh.body).includes(Buffer.from('"id"'))).toBe(false);

    const known = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "Bob-Shares@Example.com" },
    });
    expect(known.statusCode).toBe(201);
    expect(normalizeInviteBody(known.json() as InviteBody)).toEqual({
      ...normalizeInviteBody(freshBody),
      invitee_email: "bob-shares@example.com",
    });

    const dup = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "bob-shares@example.com" },
    });
    expect(dup.statusCode).toBe(201);
    expect(normalizeInviteBody(dup.json() as InviteBody)).toEqual(
      normalizeInviteBody(known.json() as InviteBody),
    );
    expect(dup.json() as InviteBody).not.toHaveProperty("id");
    expect(JSON.stringify(dup.json())).not.toMatch(/"id"\s*:/);

    // Accept bob, change email — alias invite must add a list row like an unknown email.
    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers,
    });
    const bobShare = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === "bob-shares@example.com");
    expect(bobShare).toBeDefined();
    await withOwner(appPool, aliceId, async (client) => {
      await client.query(
        `UPDATE stream_shares
         SET status = 'active', accepted_at = now(), grantee_id = $2
         WHERE id = $1`,
        [bobShare!.id, bobId],
      );
    });
    await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [
      "bob-renamed@example.com",
      bobId,
    ]);

    const beforeUnknown = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers,
    });
    const beforeUnknownCount = (beforeUnknown.json() as { shares: unknown[] }).shares.length;
    const unknownProbe = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "totally-unknown-probe@example.com" },
    });
    expect(unknownProbe.statusCode).toBe(201);
    const afterUnknown = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers,
    });
    expect((afterUnknown.json() as { shares: unknown[] }).shares.length).toBe(
      beforeUnknownCount + 1,
    );

    const beforeAlias = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers,
    });
    const beforeAliasCount = (beforeAlias.json() as { shares: unknown[] }).shares.length;
    const aliasInvite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "Bob-Renamed@Example.com" },
    });
    expect(aliasInvite.statusCode).toBe(201);
    expect(normalizeInviteBody(aliasInvite.json() as InviteBody)).toEqual({
      ...normalizeInviteBody(freshBody),
      invitee_email: "bob-renamed@example.com",
    });
    const afterAlias = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers,
    });
    const afterAliasShares = (
      afterAlias.json() as { shares: Array<{ invitee_email: string; status: string }> }
    ).shares;
    expect(afterAliasShares.length).toBe(beforeAliasCount + 1);
    expect(
      afterAliasShares.some(
        (s) => s.invitee_email === "bob-renamed@example.com" && s.status === "pending",
      ),
    ).toBe(true);
  });

  it("foreign stream → 404; PAT → 403; CSRF required on writes", async () => {
    const foreignStream = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Bob stream', 'rules') RETURNING id`,
        [bobId],
      )
    ).rows[0]!.id;
    const headers = await sessionHeaders();

    const foreign = await app.inject({
      method: "POST",
      url: `/v1/streams/${foreignStream}/shares`,
      headers,
      payload: { email: "x@example.com" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", foreign, 404);
    expect((foreign.json() as { code: string }).code).toBe("not_found");

    const patGet = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: { authorization: `Bearer ${patSecret}` },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "get", patGet, 403);
    expect((patGet.json() as { code: string }).code).toBe("forbidden");

    const noCsrf = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: {
        cookie: `sms_session=${aliceSession}`,
        origin: "http://127.0.0.1:8080",
        "content-type": "application/json",
      },
      payload: { email: "csrf@example.com" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", noCsrf, 403);
    expect((noCsrf.json() as { code: string }).code).toBe("csrf_rejected");
  });

  it("enforces per-stream share cap with 429 for unknown and grantee-alias alike (STH-85)", async () => {
    const headers = await sessionHeaders();
    const capStream = (
      await app.inject({
        method: "POST",
        url: "/v1/streams",
        headers,
        payload: {
          name: "Cap stream",
          mode: "rules",
          rules_json: [{ type: "sender_equals", value: "__inert__" }],
        },
      })
    ).json() as { id: string };

    // First invite goes to bob and is accepted so a grantee-alias probe is possible at the cap.
    const bobCap = await app.inject({
      method: "POST",
      url: `/v1/streams/${capStream.id}/shares`,
      headers,
      payload: { email: "bob-renamed@example.com" },
    });
    expect(bobCap.statusCode).toBe(201);
    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${capStream.id}/shares`,
      headers,
    });
    const bobRow = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === "bob-renamed@example.com");
    expect(bobRow).toBeDefined();
    await withOwner(appPool, aliceId, async (client) => {
      await client.query(
        `UPDATE stream_shares
         SET status = 'active', accepted_at = now(), grantee_id = $2
         WHERE id = $1`,
        [bobRow!.id, bobId],
      );
    });

    for (let i = 1; i < 10; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/streams/${capStream.id}/shares`,
        headers,
        payload: { email: `cap-${i}@example.com` },
      });
      expect(res.statusCode, `invite ${i}`).toBe(201);
    }

    const overflowUnknown = await app.inject({
      method: "POST",
      url: `/v1/streams/${capStream.id}/shares`,
      headers,
      payload: { email: "cap-overflow@example.com" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", overflowUnknown, 429);
    expect((overflowUnknown.json() as { code: string }).code).toBe("share_limit_per_stream");

    const overflowAlias = await app.inject({
      method: "POST",
      url: `/v1/streams/${capStream.id}/shares`,
      headers,
      payload: { email: "bob-alias-at-cap@example.com" },
    });
    // Same status as unknown — caps run before any account/dedupe branch.
    expect(overflowAlias.statusCode).toBe(overflowUnknown.statusCode);
    expect((overflowAlias.json() as { code: string }).code).toBe("share_limit_per_stream");

    // Seed bob's current email as an alias of the active grantee.
    await admin.query(`UPDATE users SET email = $1 WHERE id = $2`, [
      "bob-alias-at-cap@example.com",
      bobId,
    ]);
    const overflowAliasKnown = await app.inject({
      method: "POST",
      url: `/v1/streams/${capStream.id}/shares`,
      headers,
      payload: { email: "bob-alias-at-cap@example.com" },
    });
    expect(overflowAliasKnown.statusCode).toBe(overflowUnknown.statusCode);
    expect((overflowAliasKnown.json() as { code: string }).code).toBe("share_limit_per_stream");
  });

  it("enforces 25 pending-per-owner and 20 invites/hour with 429", async () => {
    const headers = await sessionHeaders();
    await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
      `share_invite:${aliceId}`,
    ]);

    // Seed 25 pending via SQL so the hourly limiter does not mask the pending cap.
    const streamIds: string[] = [];
    for (let s = 0; s < 3; s += 1) {
      const created = (
        await admin.query<{ id: string }>(
          `INSERT INTO streams (owner_id, name, mode) VALUES ($1, $2, 'rules') RETURNING id`,
          [aliceId, `Pending cap ${s}`],
        )
      ).rows[0]!.id;
      streamIds.push(created);
    }
    let pendingCreated = 0;
    for (const sid of streamIds) {
      for (let i = 0; i < 10 && pendingCreated < 25; i += 1) {
        await admin.query(
          `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, status, expires_at)
           VALUES ($1, $2, $3, 'pending', now() + interval '7 days')`,
          [aliceId, sid, `pending-seed-${pendingCreated}@example.com`],
        );
        pendingCreated += 1;
      }
    }
    expect(pendingCreated).toBe(25);

    // streamIds[2] has only 5 pending (<10 stream cap) so the owner pending cap fires.
    const pendingOverflow = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamIds[2]}/shares`,
      headers,
      payload: { email: "pending-overflow@example.com" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", pendingOverflow, 429);
    expect((pendingOverflow.json() as { code: string; detail?: string }).code).toBe(
      "share_limit_pending_owner",
    );
    expect((pendingOverflow.json() as { detail?: string }).detail).toMatch(/pending/i);

    // Hourly: clear pending so caps do not mask the rate limiter, reset bucket, burn 20.
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE owner_id = $1 AND status = 'pending'`,
      [aliceId],
    );
    await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
      `share_invite:${aliceId}`,
    ]);

    // Two fill streams (10 each) plus an empty probe stream so only the hourly
    // limiter fires on the overflow invite.
    const hourlyStreams: string[] = [];
    for (let s = 0; s < 3; s += 1) {
      hourlyStreams.push(
        (
          await admin.query<{ id: string }>(
            `INSERT INTO streams (owner_id, name, mode) VALUES ($1, $2, 'rules')
             RETURNING id`,
            [aliceId, `Hourly cap ${s}`],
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
        payload: { email: `hourly-${i}@example.com` },
      });
      expect(res.statusCode, `hourly ${i}`).toBe(201);
    }
    const hourlyOverflow = await app.inject({
      method: "POST",
      url: `/v1/streams/${hourlyStreams[2]}/shares`,
      headers,
      payload: { email: "hourly-overflow@example.com" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", hourlyOverflow, 429);
    expect((hourlyOverflow.json() as { code: string; detail?: string }).code).toBe(
      "invite_rate_limited",
    );
    expect((hourlyOverflow.json() as { detail?: string }).detail).toMatch(/invite rate/i);
    const retryAfter = hourlyOverflow.headers["retry-after"];
    expect(retryAfter).toBeDefined();
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it("POST invite 400 for invalid email and self-invite includes errors[{path:email}] (STH-102)", async () => {
    const headers = await sessionHeaders();
    // Invalid-email is checked before the hourly limiter; self-invite runs
    // after it. Clear the bucket so a prior 20/hour burn in this file cannot
    // turn self-invite into a 429.
    await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
      `share_invite:${aliceId}`,
    ]);

    const badEmail = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "not-an-email" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", badEmail, 400);
    expect(badEmail.json()).toMatchObject({
      code: "invalid_request",
      errors: [{ path: "email", message: "Invalid invite email" }],
    });

    const selfInvite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "Alice-Shares@Example.com" },
    });
    expectAuthProblem(userApi, "/v1/streams/{id}/shares", "post", selfInvite, 400);
    expect(selfInvite.json()).toMatchObject({
      code: "invalid_request",
      errors: [{ path: "email", message: "Cannot share a stream with yourself" }],
    });
  });

  it("DELETE with another owner's share id is 404 and leaves their share untouched", async () => {
    const headers = await sessionHeaders();
    const bobStream = (
      await admin.query<{ id: string }>(
        `INSERT INTO streams (owner_id, name, mode) VALUES ($1, 'Bob private', 'rules')
         RETURNING id`,
        [bobId],
      )
    ).rows[0]!.id;
    const bobShare = (
      await admin.query<{ id: string }>(
        `INSERT INTO stream_shares (owner_id, stream_id, invitee_email, grantee_id, status)
         VALUES ($1, $2, 'kid@example.com', NULL, 'pending')
         RETURNING id`,
        [bobId, bobStream],
      )
    ).rows[0]!.id;

    const delForeignStream = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${bobStream}/shares/${bobShare}`,
      headers,
    });
    expect(delForeignStream.statusCode).toBe(404);

    const delWrongStream = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${streamId}/shares/${bobShare}`,
      headers,
    });
    expect(delWrongStream.statusCode).toBe(404);

    const { rows } = await admin.query<{ status: string }>(
      `SELECT status FROM stream_shares WHERE id = $1`,
      [bobShare],
    );
    expect(rows[0]?.status).toBe("pending");
  });

  it("revokes idempotently, audits invite/revoke, and blocks shared_stream_page", async () => {
    const headers = await sessionHeaders();
    await admin.query(`DELETE FROM app.rate_limit_buckets WHERE bucket_key = $1`, [
      `share_invite:${aliceId}`,
    ]);
    await admin.query(
      `UPDATE stream_shares
       SET status = 'revoked', ended_at = now()
       WHERE owner_id = $1 AND status = 'pending'`,
      [aliceId],
    );
    const grantee2 = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email) VALUES ('carol-shares@example.com') RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [grantee2]);

    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers,
      payload: { email: "carol-shares@example.com" },
    });
    expect(invite.statusCode).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers,
    });
    expectOpenApiResponse(userApi, "/v1/streams/{id}/shares", "get", listed, {
      status: 200,
      contentType: "application/json",
    });
    const share = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === "carol-shares@example.com");
    expect(share).toBeDefined();

    await withOwner(appPool, aliceId, async (client) => {
      await client.query(
        `UPDATE stream_shares
         SET status = 'active', accepted_at = now(), grantee_id = $2
         WHERE id = $1`,
        [share!.id, grantee2],
      );
    });

    const first = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${streamId}/shares/${share!.id}`,
      headers,
    });
    expect(first.statusCode).toBe(204);
    const second = await app.inject({
      method: "DELETE",
      url: `/v1/streams/${streamId}/shares/${share!.id}`,
      headers,
    });
    expect(second.statusCode).toBe(204);

    const { rows: audits } = await withOwner(appPool, aliceId, async (client) => {
      return client.query<{ action: string }>(
        `SELECT action FROM audit_log
         WHERE stream_id = $1 AND action IN ('share.invite', 'share.revoke')
         ORDER BY at ASC`,
        [streamId],
      );
    });
    expect(audits.map((r) => r.action)).toEqual(
      expect.arrayContaining(["share.invite", "share.revoke"]),
    );
    expect(audits.filter((r) => r.action === "share.revoke")).toHaveLength(1);

    const { PgShareRepository } =
      await import("../../src/adapters/db-postgres/share-repository.js");
    const shares = new PgShareRepository(appPool);
    const page = await shares.pageMessages({
      viewerId: grantee2,
      streamId,
      limit: 10,
      order: "received_at",
    });
    expect(page.messages).toBeNull();
  });
});
