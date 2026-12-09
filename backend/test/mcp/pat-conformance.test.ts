/**
 * STH-94 — PAT-only MCP isolation and conformance suite.
 *
 * Real MCP (Streamable HTTP) → real API → real Postgres with FORCE RLS.
 * No OAuth / DCR / PKCE / agent-key / consent cases.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createJwtVerifier } from "../../src/adapters/auth-oidc/jwt.js";
import { AesGcmBodyCodec, DekCache } from "../../src/adapters/body-codec/index.js";
import { MemoryKeyWrapper } from "../../src/adapters/key-wrapper/index.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import { PgUserKeyRepository } from "../../src/adapters/db-postgres/user-key-repository.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
import { buildMcpApp } from "../../src/adapters/mcp/app.js";
import { GatewayApiClient } from "../../src/adapters/mcp/api-client.js";
import { loadMcpConfig } from "../../src/adapters/mcp/config.js";
import { MCP_WWW_AUTHENTICATE } from "../../src/adapters/mcp/auth.js";
import {
  createInMemoryFixedWindowRateLimiter,
  mcpPatRateLimitBucketKey,
  type McpRateLimiter,
} from "../../src/adapters/mcp/rate-limit.js";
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
const SECRET_BODY = "OTP-SECRET-BODY-sth94-never-log";
const FOREIGN_STREAM_ID = "018f3c2a-9b4d-7e21-a456-426614174099";
const CF_ACCESS_CLIENT_ID = "cf-access-client-id-sth94-value";
const CF_ACCESS_CLIENT_SECRET = "cf-access-client-secret-sth94-value";
const CF_ACCESS_JWT_ASSERTION = "cf-access-jwt-assertion-sth94-value";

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

type SessionUser = {
  session: string;
  csrf: string;
  id: string;
  email: string;
  name: string;
};

type Pat = { id: string; secret: string };

function parseToolText(result: unknown): { isError: boolean; text: string; parsed?: unknown } {
  const r = result as {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
  };
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  const out: { isError: boolean; text: string; parsed?: unknown } = {
    isError: r.isError === true,
    text,
  };
  try {
    out.parsed = JSON.parse(text);
  } catch {
    /* non-JSON tool text */
  }
  return out;
}

describe.skipIf(!migratorOk)("MCP PAT conformance (STH-94)", () => {
  let admin: Pool;
  let appPool: Pool;
  let mock: MockOidc;
  let api: FastifyInstance;
  let mcp: FastifyInstance;
  let apiBaseUrl: string;
  let mcpBaseUrl: string;
  let streams: PgStreamRepository;
  let queue: MemoryQueuePublisher;
  let bodyCodec: AesGcmBodyCodec;
  let apiLog: LogCapture;
  let mcpLog: LogCapture;
  let tokenRateLimiter: McpRateLimiter;
  let ipRateLimiter: McpRateLimiter;

  let alice: SessionUser;
  let bob: SessionUser;
  let alicePat: Pat;
  let bobPat: Pat;
  let aliceRevokePat: Pat;
  let aliceExpirePat: Pat;

  let streamOwnA: string;
  let streamFromB: string;
  let streamShareRevoke: string;
  let aliceDeviceId: string;
  let bobDeviceId: string;
  let bobShareOfAliceId: string;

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
  }): Promise<SessionUser> {
    const login = await api.inject({ method: "GET", url: "/v1/auth/login" });
    const oauthCookie = cookieValue(login, "sms_oauth")!;
    const idpRes = await fetch(login.headers.location!, { redirect: "manual" });
    const callbackUrl = new URL(idpRes.headers.get("location")!);
    const code = callbackUrl.searchParams.get("code");
    if (code) {
      mock.setCodeClaims(code, { ...claims, amr: ["pwd", "otp"] });
    }
    const callbackPath = callbackUrl.toString().replace("http://127.0.0.1:8080", "");
    const callback = await api.inject({
      method: "GET",
      url: callbackPath,
      cookies: { sms_oauth: oauthCookie },
    });
    expect(callback.statusCode).toBe(302);
    const session = cookieValue(callback, "sms_session")!;
    const csrf = cookieValue(callback, "sms_csrf")!;
    const me = await api.inject({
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

  async function createPat(user: SessionUser, name: string): Promise<Pat> {
    const res = await api.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: await headersFor(user),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: string; token: string };
    return { id: body.id, secret: body.token };
  }

  async function inviteAndAccept(
    owner: SessionUser,
    grantee: SessionUser,
    streamId: string,
  ): Promise<string> {
    const invite = await api.inject({
      method: "POST",
      url: `/v1/streams/${streamId}/shares`,
      headers: await headersFor(owner),
      payload: { email: grantee.email },
    });
    expect(invite.statusCode).toBe(201);
    const listed = await api.inject({
      method: "GET",
      url: `/v1/streams/${streamId}/shares`,
      headers: await headersFor(owner),
    });
    const shareId = (
      listed.json() as { shares: Array<{ id: string; invitee_email: string }> }
    ).shares.find((s) => s.invitee_email === grantee.email.toLowerCase())!.id;
    const accepted = await api.inject({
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
         ) VALUES ($1, $2, $3, '+1555940001', $4, $5, 0, 'inbound')
         RETURNING id`,
        [opts.ownerId, opts.deviceId, opts.deviceMsgId, Buffer.from(ciphertext), opts.receivedAt],
      );
      return rows[0]!.id;
    });
  }

  async function listen(app: FastifyInstance): Promise<string> {
    const addr = await app.listen({ host: "127.0.0.1", port: 0 });
    if (typeof addr === "string") return addr;
    const a = app.server.address();
    if (!a || typeof a === "string") throw new Error("listen failed");
    return `http://127.0.0.1:${a.port}`;
  }

  type CapturedFetch = {
    lastStatus?: number;
    lastWwwAuthenticate?: string | null;
    lastBodyText?: string;
  };

  function makeCapturingFetch(capture: CapturedFetch): typeof fetch {
    return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const res = await fetch(input, init);
      capture.lastStatus = res.status;
      capture.lastWwwAuthenticate = res.headers.get("www-authenticate");
      const clone = res.clone();
      capture.lastBodyText = await clone.text().catch(() => "");
      return res;
    }) as typeof fetch;
  }

  async function withMcpClient<T>(
    pat: string,
    fn: (client: Client) => Promise<T>,
    options?: {
      extraHeaders?: Record<string, string>;
      capture?: CapturedFetch;
    },
  ): Promise<T> {
    const client = new Client({ name: "sth-94-conformance", version: "0.0.0" });
    const headers: Record<string, string> = {
      authorization: `Bearer ${pat}`,
      ...(options?.extraHeaders ?? {}),
    };
    const transport = new StreamableHTTPClientTransport(new URL(`${mcpBaseUrl}/mcp`), {
      requestInit: { headers },
      ...(options?.capture ? { fetch: makeCapturingFetch(options.capture) } : {}),
    });
    try {
      await client.connect(transport);
      return await fn(client);
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  async function callTool(
    pat: string,
    name: string,
    args: Record<string, unknown>,
    options?: { extraHeaders?: Record<string, string>; capture?: CapturedFetch },
  ) {
    return withMcpClient(
      pat,
      async (client) => {
        const result = await client.callTool({ name, arguments: args });
        return parseToolText(result);
      },
      options,
    );
  }

  async function postMcpRaw(
    authorization: string | undefined,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ status: number; wwwAuthenticate: string | null; text: string }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...extraHeaders,
    };
    if (authorization !== undefined) {
      headers.authorization = authorization;
    }
    const res = await fetch(`${mcpBaseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      wwwAuthenticate: res.headers.get("www-authenticate"),
      text: await res.text(),
    };
  }

  function assertNoSecretsInBlob(blob: string, pats: string[]): void {
    for (const pat of pats) {
      expect(blob).not.toContain(pat);
    }
    expect(blob).not.toMatch(/smsg_pat_[0-9a-f-]{36}_/i);
    expect(blob).not.toContain(CF_ACCESS_CLIENT_SECRET);
    expect(blob).not.toContain(CF_ACCESS_CLIENT_ID);
    expect(blob).not.toContain(CF_ACCESS_JWT_ASSERTION);
    expect(blob).not.toMatch(/CF-Access-Client-Secret/i);
    expect(blob).not.toMatch(/CF-Access-Client-Id/i);
    expect(blob).not.toMatch(/CF-Access-Jwt-Assertion/i);
    expect(blob).not.toMatch(/cf-access-jwt-assertion/i);
    expect(blob).not.toMatch(/Authorization\s*:/i);
  }

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    appPool = createAppPool();
    queue = new MemoryQueuePublisher();
    streams = new PgStreamRepository(appPool, queue);
    apiLog = createLogCapture();
    mcpLog = createLogCapture();
    tokenRateLimiter = createInMemoryFixedWindowRateLimiter({ maxBuckets: 64 });
    ipRateLimiter = createInMemoryFixedWindowRateLimiter({ maxBuckets: 64 });

    mock = await startMockOidc({
      clientId: "sms-gateway-test",
      clientSecret: "dev-only-test-client-secret",
      redirectUri: "http://127.0.0.1:8080/v1/auth/callback",
      defaultClaims: {
        sub: "sub-alice-sth94",
        email: "alice-sth94@example.com",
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
    bodyCodec = new AesGcmBodyCodec({
      keyWrapper: new MemoryKeyWrapper(),
      userKeys: new PgUserKeyRepository(appPool),
      cache: new DekCache({ ttlMs: 300_000, maxEntries: 100 }),
    });

    api = await buildApp(config, {
      pool: appPool,
      queuePublisher: queue,
      bodyCodec,
      loggerDestination: apiLog,
      auth: {
        config: config.oidc,
        jwtVerifier,
        skipDiscovery: false,
      },
    });
    await api.ready();
    apiBaseUrl = await listen(api);

    alice = await loginAs({
      sub: "sub-alice-sth94",
      email: "alice-sth94@example.com",
      name: "Alice Owner",
    });
    bob = await loginAs({
      sub: "sub-bob-sth94",
      email: "bob-sth94@example.com",
      name: "Bob Grantee",
    });

    // Distinct DEKs before encrypting.
    await bodyCodec.encode(
      {
        ownerId: alice.id,
        deviceId: "00000000-0000-4000-8000-0000000000a1",
        deviceMsgId: "warmup-a",
      },
      "alice-warmup",
    );
    await bodyCodec.encode(
      {
        ownerId: bob.id,
        deviceId: "00000000-0000-4000-8000-0000000000b1",
        deviceMsgId: "warmup-b",
      },
      "bob-warmup",
    );

    alicePat = await createPat(alice, "alice-mcp-pat");
    bobPat = await createPat(bob, "bob-mcp-pat");
    aliceRevokePat = await createPat(alice, "alice-revoke-pat");
    aliceExpirePat = await createPat(alice, "alice-expire-pat");

    const createdOwn = await api.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(alice),
      payload: {
        name: "Alice Private",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["OTP"] }],
      },
    });
    expect(createdOwn.statusCode).toBe(201);
    streamOwnA = (createdOwn.json() as { id: string }).id;

    const createdShareRevoke = await api.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(alice),
      payload: {
        name: "Alice ShareThenRevoke",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["SHARE"] }],
      },
    });
    expect(createdShareRevoke.statusCode).toBe(201);
    streamShareRevoke = (createdShareRevoke.json() as { id: string }).id;

    const createdFromB = await api.inject({
      method: "POST",
      url: "/v1/streams",
      headers: await headersFor(bob),
      payload: {
        name: "Bob Shared With Alice",
        mode: "rules",
        rules_json: [{ type: "body_keyword", match: "any", keywords: ["BOB"] }],
      },
    });
    expect(createdFromB.statusCode).toBe(201);
    streamFromB = (createdFromB.json() as { id: string }).id;

    aliceDeviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'alice-phone-sth94', '{}'::jsonb, 'active') RETURNING id`,
        [alice.id],
      )
    ).rows[0]!.id;
    bobDeviceId = (
      await admin.query<{ id: string }>(
        `INSERT INTO devices (owner_id, name, platform_info, status)
         VALUES ($1, 'bob-phone-sth94', '{}'::jsonb, 'active') RETURNING id`,
        [bob.id],
      )
    ).rows[0]!.id;

    const aliceMsgId = await seedMessage({
      ownerId: alice.id,
      deviceId: aliceDeviceId,
      deviceMsgId: "sth94-a-0",
      body: `${SECRET_BODY}-A`,
      receivedAt: new Date(Date.UTC(2026, 11, 1, 10, 0, 0)),
    });
    const aliceShareMsgId = await seedMessage({
      ownerId: alice.id,
      deviceId: aliceDeviceId,
      deviceMsgId: "sth94-share-0",
      body: "SHARE-BODY-for-revoke",
      receivedAt: new Date(Date.UTC(2026, 11, 1, 11, 0, 0)),
    });
    const bobMsgId = await seedMessage({
      ownerId: bob.id,
      deviceId: bobDeviceId,
      deviceMsgId: "sth94-b-0",
      body: "BOB-SHARED-BODY",
      receivedAt: new Date(Date.UTC(2026, 11, 1, 12, 0, 0)),
    });

    await streams.addMemberships({
      ownerId: alice.id,
      streamId: streamOwnA,
      items: [{ messageId: aliceMsgId, matchedBy: "rule", confidence: null, streamVersion: 1 }],
    });
    await streams.addMemberships({
      ownerId: alice.id,
      streamId: streamShareRevoke,
      items: [
        { messageId: aliceShareMsgId, matchedBy: "rule", confidence: null, streamVersion: 1 },
      ],
    });
    await streams.addMemberships({
      ownerId: bob.id,
      streamId: streamFromB,
      items: [{ messageId: bobMsgId, matchedBy: "rule", confidence: null, streamVersion: 1 }],
    });

    await inviteAndAccept(bob, alice, streamFromB);

    const mcpConfig = loadMcpConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "info",
      HOST: "127.0.0.1",
      PORT: "18094",
      MCP_PUBLIC_URL: "http://127.0.0.1:8081",
      API_INTERNAL_URL: apiBaseUrl,
      MCP_ALLOWED_ORIGINS: "",
      TRUST_PROXY: "false",
      MCP_UPSTREAM_TIMEOUT_MS: "5000",
    });
    mcp = await buildMcpApp(mcpConfig, {
      apiClient: new GatewayApiClient({ baseUrl: apiBaseUrl, timeoutMs: 5_000 }),
      rateLimiter: tokenRateLimiter,
      ipRateLimiter,
      loggerDestination: mcpLog,
    });
    mcpBaseUrl = await listen(mcp);

    apiLog.lines.length = 0;
    mcpLog.lines.length = 0;
  }, 180_000);

  afterAll(async () => {
    await mcp?.close();
    await api?.close();
    await mock?.close();
    await appPool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  it("1. owner A PAT lists own+shared streams; get/search own; read shared; search shared errors", async () => {
    const listed = await callTool(alicePat.secret, "list_streams", { limit: 50 });
    expect(listed.isError).toBe(false);
    const streamsList = (listed.parsed as { streams: Array<{ id: string; shared?: boolean }> })
      .streams;
    const ids = streamsList.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([streamOwnA, streamFromB]));
    expect(streamsList.find((s) => s.id === streamOwnA)?.shared).toBe(false);
    expect(streamsList.find((s) => s.id === streamFromB)?.shared).toBe(true);

    const ownMsgs = await callTool(alicePat.secret, "get_stream_messages", {
      stream_id: streamOwnA,
      limit: 10,
    });
    expect(ownMsgs.isError).toBe(false);
    expect(JSON.stringify(ownMsgs.parsed)).toContain(SECRET_BODY);

    const ownSearch = await callTool(alicePat.secret, "search_stream", {
      stream_id: streamOwnA,
      query: "OTP-SECRET",
      limit: 10,
    });
    expect(ownSearch.isError).toBe(false);
    expect(JSON.stringify(ownSearch.parsed)).toContain(SECRET_BODY);

    const sharedMsgs = await callTool(alicePat.secret, "get_stream_messages", {
      stream_id: streamFromB,
      limit: 10,
    });
    expect(sharedMsgs.isError).toBe(false);
    expect(JSON.stringify(sharedMsgs.parsed)).toContain("BOB-SHARED-BODY");

    const sharedSearch = await callTool(alicePat.secret, "search_stream", {
      stream_id: streamFromB,
      query: "BOB",
    });
    expect(sharedSearch.isError).toBe(true);
    expect(sharedSearch.text).toMatch(/search_not_supported_for_shared_stream/);
  });

  it("2. owner B PAT cannot list/read/search A's private stream (uniform Not found)", async () => {
    const listed = await callTool(bobPat.secret, "list_streams", { limit: 50 });
    expect(listed.isError).toBe(false);
    const ids = (listed.parsed as { streams: Array<{ id: string }> }).streams.map((s) => s.id);
    expect(ids).not.toContain(streamOwnA);

    const missingGet = await callTool(bobPat.secret, "get_stream_messages", {
      stream_id: FOREIGN_STREAM_ID,
      limit: 10,
    });
    const foreignGet = await callTool(bobPat.secret, "get_stream_messages", {
      stream_id: streamOwnA,
      limit: 10,
    });
    expect(missingGet.isError).toBe(true);
    expect(foreignGet.isError).toBe(true);
    expect(foreignGet.text).toBe(missingGet.text);
    expect(foreignGet.text).toBe("Not found");

    const missingSearch = await callTool(bobPat.secret, "search_stream", {
      stream_id: FOREIGN_STREAM_ID,
      query: "OTP",
    });
    const foreignSearch = await callTool(bobPat.secret, "search_stream", {
      stream_id: streamOwnA,
      query: "OTP",
    });
    expect(missingSearch.isError).toBe(true);
    expect(foreignSearch.isError).toBe(true);
    expect(foreignSearch.text).toBe(missingSearch.text);
    expect(foreignSearch.text).toBe("Not found");
  });

  it("3. missing, malformed, or expired PAT gets HTTP 401 with WWW-Authenticate: Bearer", async () => {
    const pingBody = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

    const missing = await postMcpRaw(undefined, pingBody);
    expect(missing.status).toBe(401);
    expect(missing.wwwAuthenticate).toBe(MCP_WWW_AUTHENTICATE);

    const malformed = await postMcpRaw("Bearer not-a-pat", pingBody);
    expect(malformed.status).toBe(401);
    expect(malformed.wwwAuthenticate).toBe(MCP_WWW_AUTHENTICATE);

    await admin.query(
      `UPDATE owner_access_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [aliceExpirePat.id],
    );
    const expired = await postMcpRaw(`Bearer ${aliceExpirePat.secret}`, pingBody);
    expect(expired.status).toBe(401);
    expect(expired.wwwAuthenticate).toBe(MCP_WWW_AUTHENTICATE);

    // SDK client surfaces the same transport 401 for an expired PAT.
    const capture: CapturedFetch = {};
    await expect(
      withMcpClient(aliceExpirePat.secret, async () => undefined, { capture }),
    ).rejects.toBeInstanceOf(StreamableHTTPError);
    expect(capture.lastStatus).toBe(401);
    expect(capture.lastWwwAuthenticate).toBe(MCP_WWW_AUTHENTICATE);
  });

  it("4. revoking A's PAT makes the next MCP call fail with 401", async () => {
    const ok = await callTool(aliceRevokePat.secret, "list_streams", { limit: 10 });
    expect(ok.isError).toBe(false);

    const revoke = await api.inject({
      method: "DELETE",
      url: `/v1/tokens/${aliceRevokePat.id}`,
      headers: await headersFor(alice),
    });
    expect(revoke.statusCode).toBe(204);

    const denied = await postMcpRaw(`Bearer ${aliceRevokePat.secret}`, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    expect(denied.status).toBe(401);
    expect(denied.wwwAuthenticate).toBe(MCP_WWW_AUTHENTICATE);
  });

  it("5. PAT and CF-Access headers never appear in MCP/API logs or error bodies", async () => {
    apiLog.lines.length = 0;
    mcpLog.lines.length = 0;
    const pats = [alicePat.secret, bobPat.secret, aliceRevokePat.secret, aliceExpirePat.secret];
    const cfHeaders = {
      "cf-access-client-id": CF_ACCESS_CLIENT_ID,
      "cf-access-client-secret": CF_ACCESS_CLIENT_SECRET,
      "cf-access-jwt-assertion": CF_ACCESS_JWT_ASSERTION,
    };

    const capture: CapturedFetch = {};
    await callTool(
      alicePat.secret,
      "list_streams",
      { limit: 10 },
      {
        extraHeaders: cfHeaders,
        capture,
      },
    );

    const missing = await postMcpRaw(
      undefined,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      },
      cfHeaders,
    );
    const malformed = await postMcpRaw(
      "Bearer not-a-pat",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      },
      cfHeaders,
    );
    const expired = await postMcpRaw(
      `Bearer ${aliceExpirePat.secret}`,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      },
      cfHeaders,
    );
    const foreign = await callTool(bobPat.secret, "get_stream_messages", {
      stream_id: streamOwnA,
      limit: 5,
    });

    const logBlob = [...apiLog.lines, ...mcpLog.lines].join("");
    expect(logBlob.length).toBeGreaterThan(0);
    assertNoSecretsInBlob(logBlob, pats);

    for (const body of [
      missing.text,
      malformed.text,
      expired.text,
      foreign.text,
      capture.lastBodyText ?? "",
    ]) {
      assertNoSecretsInBlob(body, pats);
    }
  });

  it("6. revoking a share removes B's MCP access on the next call", async () => {
    bobShareOfAliceId = await inviteAndAccept(alice, bob, streamShareRevoke);

    const before = await callTool(bobPat.secret, "get_stream_messages", {
      stream_id: streamShareRevoke,
      limit: 10,
    });
    expect(before.isError).toBe(false);
    expect(JSON.stringify(before.parsed)).toContain("SHARE-BODY-for-revoke");

    const revoke = await api.inject({
      method: "DELETE",
      url: `/v1/streams/${streamShareRevoke}/shares/${bobShareOfAliceId}`,
      headers: await headersFor(alice),
    });
    expect(revoke.statusCode).toBe(204);

    const after = await callTool(bobPat.secret, "get_stream_messages", {
      stream_id: streamShareRevoke,
      limit: 10,
    });
    expect(after.isError).toBe(true);
    expect(after.text).toBe("Not found");

    const listed = await callTool(bobPat.secret, "list_streams", { limit: 50 });
    expect(listed.isError).toBe(false);
    const ids = (listed.parsed as { streams: Array<{ id: string }> }).streams.map((s) => s.id);
    expect(ids).not.toContain(streamShareRevoke);
  });

  it("7. failed PAT probe leaves no per-token rate-limit bucket (#31 minor 4)", async () => {
    // Dedicated limiters so prior cases cannot leave PAT buckets behind.
    const probeTokenLimiter = createInMemoryFixedWindowRateLimiter({ maxBuckets: 64 });
    const probeIpLimiter = createInMemoryFixedWindowRateLimiter({ maxBuckets: 64 });
    const probeMcp = await buildMcpApp(
      loadMcpConfig({
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        HOST: "127.0.0.1",
        PORT: "18095",
        MCP_PUBLIC_URL: "http://127.0.0.1:8081",
        API_INTERNAL_URL: apiBaseUrl,
        TRUST_PROXY: "false",
        MCP_UPSTREAM_TIMEOUT_MS: "5000",
      }),
      {
        apiClient: new GatewayApiClient({ baseUrl: apiBaseUrl, timeoutMs: 5_000 }),
        rateLimiter: probeTokenLimiter,
        ipRateLimiter: probeIpLimiter,
      },
    );
    const probeBase = await listen(probeMcp);
    const unknownPat = "smsg_pat_018f3c2a-9b4d-7e21-a456-426614174077_failed_probe_secret_value";

    try {
      expect(probeTokenLimiter.size()).toBe(0);
      const denied = await fetch(`${probeBase}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${unknownPat}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      expect(denied.status).toBe(401);
      expect(probeTokenLimiter.size()).toBe(0);
      expect(probeIpLimiter.size()).toBe(1);

      // Contrast: a successful probe creates exactly one PAT bucket.
      const ok = await fetch(`${probeBase}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${alicePat.secret}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(ok.status).toBe(200);
      expect(probeTokenLimiter.size()).toBe(1);
      expect(mcpPatRateLimitBucketKey(unknownPat)).toMatch(/^mcp:pat:[0-9a-f]{64}$/);
    } finally {
      await probeMcp.close();
    }
  });
});
