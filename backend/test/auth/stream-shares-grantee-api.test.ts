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

type IncomingShareDto = {
  id: string;
  stream_id: string;
  stream_name: string;
  status: string;
  invited_at: string;
  expires_at: string;
  accepted_at: string | null;
  owner: { display_name: string | null; email: string };
};

describe.skipIf(!migratorOk)("stream shares grantee API (STH-71)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let app: FastifyInstance;
  let userApi: OpenApiDoc;
  let aliceSession: string;
  let aliceCsrf: string;
  let aliceId: string;
  let bobSession: string;
  let bobCsrf: string;
  let bobId: string;
  let carolSession: string;
  let carolCsrf: string;
  let streamId: string;
  let patSecret: string;

  async function aliceHeaders() {
    return {
      cookie: `sms_session=${aliceSession}; sms_csrf=${aliceCsrf}`,
      "x-csrf-token": aliceCsrf,
      origin: "http://127.0.0.1:8080",
      "content-type": "application/json",
    };
  }

  async function bobHeaders() {
    return {
      cookie: `sms_session=${bobSession}; sms_csrf=${bobCsrf}`,
      "x-csrf-token": bobCsrf,
      origin: "http://127.0.0.1:8080",
      "content-type": "application/json",
    };
  }

  async function carolHeaders() {
    return {
      cookie: `sms_session=${carolSession}; sms_csrf=${carolCsrf}`,
      "x-csrf-token": carolCsrf,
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

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-alice-grantee",
        email: "alice-grantee@example.com",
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

    const alice = await loginAs({
      sub: "sub-alice-grantee",
      email: "alice-grantee@example.com",
      name: "Alice",
    });
    aliceSession = alice.session;
    aliceCsrf = alice.csrf;
    aliceId = alice.id;

    const bob = await loginAs({
      sub: "sub-bob-grantee",
      email: "bob-grantee@example.com",
      name: "Bob",
    });
    bobSession = bob.session;
    bobCsrf = bob.csrf;
    bobId = bob.id;

    const carol = await loginAs({
      sub: "sub-carol-grantee",
      email: "carol-grantee@example.com",
      name: "Carol",
    });
    carolSession = carol.session;
    carolCsrf = carol.csrf;

    const created = await app.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await aliceHeaders(),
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
      headers: await aliceHeaders(),
      payload: { name: "grantee-pat" },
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

  it("only the invited user can accept or decline; second user gets 404", async () => {
    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
      payload: { email: "bob-grantee@example.com" },
    });
    expect(invite.statusCode).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    const share = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string; status: string }> }
    ).shares.find((s) => s.invitee_email === "bob-grantee@example.com" && s.status === "pending");
    expect(share).toBeDefined();

    const foreignAccept = await app.inject({
      method: "POST",
      url: `/v1/shares/${share!.id}/accept`,
      headers: await carolHeaders(),
    });
    expectAuthProblem(userApi, "/v1/shares/{shareId}/accept", "post", foreignAccept, 404);
    expect((foreignAccept.json() as { code: string }).code).toBe("not_found");

    const foreignDecline = await app.inject({
      method: "POST",
      url: `/v1/shares/${share!.id}/decline`,
      headers: await carolHeaders(),
    });
    expectAuthProblem(userApi, "/v1/shares/{shareId}/decline", "post", foreignDecline, 404);
    const stillPending = await admin.query<{ status: string }>(
      `SELECT status FROM stream_shares WHERE id = $1`,
      [share!.id],
    );
    expect(stillPending.rows[0]?.status).toBe("pending");

    const accepted = await app.inject({
      method: "POST",
      url: `/v1/shares/${share!.id}/accept`,
      headers: await bobHeaders(),
    });
    expect(accepted.statusCode).toBe(200);
    expectOpenApiResponse(userApi, "/v1/shares/{shareId}/accept", "post", accepted, {
      status: 200,
      contentType: "application/json",
    });
    const body = accepted.json() as IncomingShareDto;
    expect(body.status).toBe("active");
    expect(body.accepted_at).toBeTruthy();
    expect(body.owner.email).toBe("alice-grantee@example.com");
    expect(JSON.stringify(body)).not.toContain("carol");
    expect(JSON.stringify(body)).not.toContain("invitee_email");

    const foreignLeave = await app.inject({
      method: "DELETE",
      url: `/v1/shares/${share!.id}`,
      headers: await carolHeaders(),
    });
    expectAuthProblem(userApi, "/v1/shares/{shareId}", "delete", foreignLeave, 404);
    const stillActive = await admin.query<{ status: string }>(
      `SELECT status FROM stream_shares WHERE id = $1`,
      [share!.id],
    );
    expect(stillActive.rows[0]?.status).toBe("active");

    const audits = await withOwner(appPool, aliceId, async (client) => {
      const { rows } = await client.query<{ action: string; actor_id: string }>(
        `SELECT action, actor_id::text AS actor_id FROM audit_log
         WHERE stream_id = $1 AND action = 'share.accept'`,
        [streamId],
      );
      return rows;
    });
    expect(audits.some((r) => r.actor_id === bobId)).toBe(true);
  });

  it("STH-101: audit uses share.owner_id when another account shares the owner email", async () => {
    const twin = (
      await admin.query<{ id: string }>(
        `INSERT INTO users (email, display_name)
         VALUES ('alice-grantee@example.com', 'Alice Twin')
         RETURNING id`,
      )
    ).rows[0]!.id;
    await admin.query(`UPDATE users SET owner_id = id WHERE id = $1`, [twin]);

    const email = "frank-grantee@example.com";
    const frank = await loginAs({
      sub: "sub-frank-grantee",
      email,
      name: "Frank",
    });
    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
      payload: { email },
    });
    expect(invite.statusCode).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    const share = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string; status: string }> }
    ).shares.find((s) => s.invitee_email === email && s.status === "pending");
    expect(share).toBeDefined();

    const accepted = await app.inject({
      method: "POST",
      url: `/v1/shares/${share!.id}/accept`,
      headers: {
        cookie: `sms_session=${frank.session}; sms_csrf=${frank.csrf}`,
        "x-csrf-token": frank.csrf,
        origin: "http://127.0.0.1:8080",
        "content-type": "application/json",
      },
    });
    expect(accepted.statusCode).toBe(200);

    const ownerCount = await withOwner(appPool, aliceId, async (client) => {
      const { rows } = await client.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM audit_log
         WHERE action = 'share.accept' AND stream_id = $1 AND actor_id = $2`,
        [streamId, frank.id],
      );
      return Number(rows[0]?.n ?? 0);
    });
    expect(ownerCount).toBe(1);

    const twinCount = await withOwner(appPool, twin, async (client) => {
      const { rows } = await client.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM audit_log
         WHERE action = 'share.accept'`,
      );
      return Number(rows[0]?.n ?? 0);
    });
    expect(twinCount).toBe(0);
  });

  it("binds an unbound invite on first login with matching account email", async () => {
    const email = "dave-new@example.com";
    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
      payload: { email },
    });
    expect(invite.statusCode).toBe(201);

    const beforeLogin = await admin.query<{ grantee_id: string | null; id: string }>(
      `SELECT id, grantee_id FROM stream_shares
       WHERE stream_id = $1 AND invitee_email = $2 AND status = 'pending'`,
      [streamId, email],
    );
    expect(beforeLogin.rows[0]?.grantee_id).toBeNull();

    const dave = await loginAs({
      sub: "sub-dave-grantee",
      email,
      name: "Dave",
    });

    const afterLogin = await admin.query<{ grantee_id: string | null }>(
      `SELECT grantee_id FROM stream_shares WHERE id = $1`,
      [beforeLogin.rows[0]!.id],
    );
    expect(afterLogin.rows[0]?.grantee_id).toBe(dave.id);

    const incoming = await app.inject({
      method: "GET",
      url: "/v1/shares/incoming",
      headers: {
        cookie: `sms_session=${dave.session}; sms_csrf=${dave.csrf}`,
        origin: "http://127.0.0.1:8080",
      },
    });
    expect(incoming.statusCode).toBe(200);
    expectOpenApiResponse(userApi, "/v1/shares/incoming", "get", incoming, {
      status: 200,
      contentType: "application/json",
    });
    const shares = (incoming.json() as { shares: IncomingShareDto[] }).shares;
    expect(shares.some((s) => s.id === beforeLogin.rows[0]!.id && s.status === "pending")).toBe(
      true,
    );
  });

  it("expired invite cannot be accepted (uniform 404)", async () => {
    const email = "erin-expired@example.com";
    // Provision Erin so the invite binds at create time.
    const erin = await loginAs({
      sub: "sub-erin-grantee",
      email,
      name: "Erin",
    });

    const invite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
      payload: { email },
    });
    expect(invite.statusCode).toBe(201);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    const share = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string; status: string }> }
    ).shares.find((s) => s.invitee_email === email && s.status === "pending");
    expect(share).toBeDefined();

    await withOwner(appPool, aliceId, async (client) => {
      await client.query(
        `UPDATE stream_shares
         SET expires_at = now() - interval '1 hour'
         WHERE id = $1`,
        [share!.id],
      );
    });

    const expired = await app.inject({
      method: "POST",
      url: `/v1/shares/${share!.id}/accept`,
      headers: {
        cookie: `sms_session=${erin.session}; sms_csrf=${erin.csrf}`,
        "x-csrf-token": erin.csrf,
        origin: "http://127.0.0.1:8080",
        "content-type": "application/json",
      },
    });
    expectAuthProblem(userApi, "/v1/shares/{shareId}/accept", "post", expired, 404);
    expect((expired.json() as { code: string }).code).toBe("not_found");
  });

  it("re-invite after decline creates a new row that needs a new accept", async () => {
    const email = "carol-grantee@example.com";
    const firstInvite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
      payload: { email },
    });
    expect(firstInvite.statusCode).toBe(201);

    const listed1 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    const first = (
      listed1.json() as { shares: Array<{ id: string; invitee_email: string; status: string }> }
    ).shares.find((s) => s.invitee_email === email && s.status === "pending");
    expect(first).toBeDefined();

    const declined = await app.inject({
      method: "POST",
      url: `/v1/shares/${first!.id}/decline`,
      headers: await carolHeaders(),
    });
    expect(declined.statusCode).toBe(200);
    expect((declined.json() as IncomingShareDto).status).toBe("declined");

    const secondInvite = await app.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
      payload: { email },
    });
    expect(secondInvite.statusCode).toBe(201);

    const listed2 = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    const second = (
      listed2.json() as { shares: Array<{ id: string; invitee_email: string; status: string }> }
    ).shares.find((s) => s.invitee_email === email && s.status === "pending");
    expect(second).toBeDefined();
    expect(second!.id).not.toBe(first!.id);

    const accepted = await app.inject({
      method: "POST",
      url: `/v1/shares/${second!.id}/accept`,
      headers: await carolHeaders(),
    });
    expect(accepted.statusCode).toBe(200);
    expect((accepted.json() as IncomingShareDto).status).toBe("active");
  });

  it("PATs get 403; CSRF enforced on writes", async () => {
    const patIncoming = await app.inject({
      method: "GET",
      url: "/v1/shares/incoming",
      headers: { authorization: `Bearer ${patSecret}` },
    });
    expectAuthProblem(userApi, "/v1/shares/incoming", "get", patIncoming, 403);

    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    const active = (listed.json() as { shares: Array<{ id: string; status: string }> }).shares.find(
      (s) => s.status === "active",
    );
    expect(active).toBeDefined();

    const patLeave = await app.inject({
      method: "DELETE",
      url: `/v1/shares/${active!.id}`,
      headers: { authorization: `Bearer ${patSecret}` },
    });
    expectAuthProblem(userApi, "/v1/shares/{shareId}", "delete", patLeave, 403);

    const noCsrf = await app.inject({
      method: "POST",
      url: `/v1/shares/${active!.id}/decline`,
      headers: {
        cookie: `sms_session=${bobSession}; sms_csrf=${bobCsrf}`,
        origin: "http://127.0.0.1:8080",
        "content-type": "application/json",
      },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("leave returns 204 then uniform 404; shared list drops the share", async () => {
    const listed = await app.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await aliceHeaders(),
    });
    // Bob accepted in the first test; use that active share.
    const share = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string; status: string }> }
    ).shares.find((s) => s.invitee_email === "bob-grantee@example.com" && s.status === "active");
    expect(share).toBeDefined();

    const leave = await app.inject({
      method: "DELETE",
      url: `/v1/shares/${share!.id}`,
      headers: await bobHeaders(),
    });
    expect(leave.statusCode).toBe(204);

    const again = await app.inject({
      method: "DELETE",
      url: `/v1/shares/${share!.id}`,
      headers: await bobHeaders(),
    });
    expectAuthProblem(userApi, "/v1/shares/{shareId}", "delete", again, 404);

    const incoming = await app.inject({
      method: "GET",
      url: "/v1/shares/incoming",
      headers: await bobHeaders(),
    });
    expect(incoming.statusCode).toBe(200);
    const shares = (incoming.json() as { shares: IncomingShareDto[] }).shares;
    expect(shares.some((s) => s.id === share!.id)).toBe(false);

    const audits = await withOwner(appPool, aliceId, async (client) => {
      const { rows } = await client.query<{ action: string }>(
        `SELECT action FROM audit_log
         WHERE stream_id = $1 AND action = 'share.leave' AND actor_id = $2`,
        [streamId, bobId],
      );
      return rows;
    });
    expect(audits.length).toBeGreaterThanOrEqual(1);
  });
});
