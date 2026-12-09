import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthUseCases } from "../src/adapters/http-fastify/auth-plugin.js";
import type { DeviceUseCases } from "../src/adapters/http-fastify/device-plugin.js";
import type { StreamUseCases } from "../src/adapters/http-fastify/stream-plugin.js";
import { InfrastructureError } from "../src/domain/errors.js";
import { buildApp } from "../src/composition/build-app.js";
import { loadConfig } from "../src/config.js";
import { REDACT_CENSOR } from "../src/logger.js";

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const DEVICE_ID = "00000000-0000-4000-8000-0000000000aa";
const TOKEN_ID = "00000000-0000-4000-8000-0000000000bb";
const SESSION_SECRET = "test-only-session-secret-32chars!!";

const SMS_BODY = "OTP-BODY-NEVER-LOG-9f3a2c";
const PAT_SECRET = "smsg_pat_00000000-0000-4000-8000-0000000000bb_ONCEONLYSECRET";
const BEARER_PAT = "smsg_pat_00000000-0000-4000-8000-0000000000cc_READPATSECRET";
const OAUTH_CODE = "oauth-code-NEVER-LOG";
const OAUTH_STATE = "oauth-state-NEVER-LOG";
const ID_TOKEN = "id-token-NEVER-LOG";
const ERR_BODY = "ERR-EMBEDDED-BODY-NEVER-LOG";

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

function assertNeverLogged(lines: string[], secrets: string[]): void {
  const joined = lines.join("");
  for (const secret of secrets) {
    expect(joined, `log must not contain ${secret}`).not.toContain(secret);
  }
}

function emptyDeviceUseCases(overrides: Partial<DeviceUseCases> = {}): DeviceUseCases {
  return {
    issuePairingCode: null,
    pairDevice: null,
    revokeDevice: null,
    listDevices: null,
    renameDevice: null,
    getDeviceMe: null,
    resolveDeviceAuth: null,
    ingestMessageBatch: null,
    listMessages: null,
    getMessage: null,
    deleteMessage: null,
    ...overrides,
  };
}

function emptyAuthUseCases(overrides: Partial<AuthUseCases> = {}): AuthUseCases {
  return {
    startLogin: null,
    completeLogin: null,
    logout: null,
    getMe: null,
    resolveSession: null,
    resolveBearer: null,
    resolveOwnerPat: null,
    createOwnerAccessToken: null,
    listOwnerAccessTokens: null,
    revokeOwnerAccessToken: null,
    ...overrides,
  };
}

function emptyStreamUseCases(overrides: Partial<StreamUseCases> = {}): StreamUseCases {
  return {
    createStream: null,
    listStreams: null,
    getStream: null,
    updateStream: null,
    deleteStream: null,
    previewStream: null,
    listStreamMessages: null,
    inviteStreamShare: null,
    listStreamShares: null,
    revokeStreamShare: null,
    listIncomingShares: null,
    respondStreamShare: null,
    leaveStreamShare: null,
    ...overrides,
  };
}

describe("logger redaction on representative routes", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it("does not log SMS bodies on device ingest", async () => {
    const capture = createLogCapture();
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
      DEVICE_API_PUBLIC_URL: "https://sms.example",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: { config: null, skipDiscovery: true, useCases: emptyAuthUseCases() },
      deviceUseCases: emptyDeviceUseCases({
        resolveDeviceAuth: {
          execute: async () => ({
            device: {
              deviceId: DEVICE_ID,
              ownerId: OWNER_ID,
              status: "active" as const,
              publicKey: "pk",
            },
          }),
        } as unknown as DeviceUseCases["resolveDeviceAuth"],
        ingestMessageBatch: {
          execute: async () => ({
            ok: true as const,
            results: [{ device_msg_id: "m1", status: "stored" as const, id: "id1" }],
          }),
        } as unknown as DeviceUseCases["ingestMessageBatch"],
      }),
    });
    await app.ready();

    const res = await app.inject({
      method: "POST",
      url: "/v1/messages:batch",
      headers: {
        "content-type": "application/json",
        "x-device-id": DEVICE_ID,
        "x-timestamp": "1700000000",
        "x-nonce": "dGVzdC1ub25jZS0xMjM0NTY",
        "x-content-sha256": "a".repeat(64),
        "x-signature": "b".repeat(86),
      },
      payload: {
        messages: [{ device_msg_id: "m1", sender: "+15551234567", body: SMS_BODY }],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(capture.lines.length).toBeGreaterThan(0);
    assertNeverLogged(capture.lines, [SMS_BODY]);
  });

  it("does not log PAT plaintext returned once from POST /v1/tokens", async () => {
    const capture = createLogCapture();
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: {
        config: null,
        skipDiscovery: true,
        useCases: emptyAuthUseCases({
          resolveBearer: {
            execute: async () => ({ ownerId: OWNER_ID }),
          } as unknown as AuthUseCases["resolveBearer"],
          createOwnerAccessToken: {
            execute: async () => ({
              secret: PAT_SECRET,
              token: {
                id: TOKEN_ID,
                name: "agent",
                createdAt: new Date("2026-12-08T00:00:00Z"),
                lastUsedAt: null,
                expiresAt: null,
                revokedAt: null,
              },
            }),
          } as unknown as AuthUseCases["createOwnerAccessToken"],
        }),
      },
    });
    await app.ready();

    const res = await app.inject({
      method: "POST",
      url: "/v1/tokens",
      headers: { authorization: "Bearer jwt-for-owner" },
      payload: { name: "agent" },
    });

    expect(res.statusCode).toBe(201);
    expect((res.json() as { token: string }).token).toBe(PAT_SECRET);
    assertNeverLogged(capture.lines, [PAT_SECRET, "ONCEONLYSECRET"]);
  });

  it("does not log Authorization Bearer PAT on owner read", async () => {
    const capture = createLogCapture();
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: {
        config: null,
        skipDiscovery: true,
        useCases: emptyAuthUseCases({
          resolveOwnerPat: {
            execute: async () => ({ ownerId: OWNER_ID }),
          } as unknown as AuthUseCases["resolveOwnerPat"],
        }),
      },
      deviceUseCases: emptyDeviceUseCases({
        listDevices: {
          execute: async () => ({ devices: [], limit: 50 }),
        } as unknown as DeviceUseCases["listDevices"],
      }),
    });
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/v1/devices",
      headers: { authorization: `Bearer ${BEARER_PAT}` },
    });

    expect(res.statusCode).toBe(200);
    assertNeverLogged(capture.lines, [BEARER_PAT, "READPATSECRET"]);
  });

  it("does not log q or sender on GET /v1/messages request logs", async () => {
    const capture = createLogCapture();
    const SEARCH = "123456";
    const SENDER = "+972501234567";
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: {
        config: null,
        skipDiscovery: true,
        useCases: emptyAuthUseCases({
          resolveOwnerPat: {
            execute: async () => ({ ownerId: OWNER_ID }),
          } as unknown as AuthUseCases["resolveOwnerPat"],
        }),
      },
      deviceUseCases: emptyDeviceUseCases({
        listMessages: {
          execute: async () => ({
            messages: [],
            nextCursor: null,
            limit: 50,
          }),
        } as unknown as DeviceUseCases["listMessages"],
      }),
    });
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: `/v1/messages?q=${SEARCH}&sender=${encodeURIComponent(SENDER)}`,
      headers: { authorization: `Bearer ${BEARER_PAT}` },
    });

    expect(res.statusCode).toBe(200);
    assertNeverLogged(capture.lines, [SEARCH, SENDER, "972501234567"]);

    const incoming = capture.lines
      .map((line) => JSON.parse(line) as { msg?: string; req?: { url?: string } })
      .find((row) => row.msg === "incoming request");
    expect(incoming?.req?.url).toContain(`q=${REDACT_CENSOR}`);
    expect(incoming?.req?.url).toContain(`sender=${REDACT_CENSOR}`);
  });

  it("does not log q on GET /v1/streams/{id}/messages request logs (STH-91)", async () => {
    const capture = createLogCapture();
    const SEARCH = "stream-search-NEVER-LOG-42";
    const STREAM_ID = "018f3c2a-9b4d-7e21-a456-426614174001";
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: {
        config: null,
        skipDiscovery: true,
        useCases: emptyAuthUseCases({
          resolveOwnerPat: {
            execute: async () => ({ ownerId: OWNER_ID }),
          } as unknown as AuthUseCases["resolveOwnerPat"],
        }),
      },
      streamUseCases: emptyStreamUseCases({
        listStreamMessages: {
          execute: async () => ({
            shared: false as const,
            messages: [],
            nextCursor: null,
            limit: 50,
            order: "received_at" as const,
          }),
        } as unknown as StreamUseCases["listStreamMessages"],
      }),
    });
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: `/v1/streams/${STREAM_ID}/messages?q=${SEARCH}&limit=10`,
      headers: { authorization: `Bearer ${BEARER_PAT}` },
    });

    expect(res.statusCode).toBe(200);
    assertNeverLogged(capture.lines, [SEARCH]);

    const incoming = capture.lines
      .map((line) => JSON.parse(line) as { msg?: string; req?: { url?: string } })
      .find((row) => row.msg === "incoming request");
    expect(incoming?.req?.url).toContain(`q=${REDACT_CENSOR}`);
    expect(incoming?.req?.url).toContain("limit=10");
  });

  it("redacts OIDC callback query params in request logs", async () => {
    const capture = createLogCapture();
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
      OIDC_ISSUER_URL: "https://idp.example/application/o/sms/",
      OIDC_CLIENT_ID: "sms-gateway-test",
      OIDC_CLIENT_SECRET: "oidc-client-secret-value",
      OIDC_REDIRECT_URI: "http://127.0.0.1:8080/v1/auth/callback",
      OIDC_AUDIENCE: "sms-gateway-test",
      SESSION_SECRET,
      REQUIRE_MFA: "false",
      OIDC_ALLOW_INSECURE: "true",
      PUBLIC_BASE_URL: "http://127.0.0.1:8080/",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: {
        config: config.oidc,
        skipDiscovery: true,
        useCases: emptyAuthUseCases({
          completeLogin: {
            execute: async () => ({
              sessionId: "session-should-not-log",
              csrfToken: "csrf-should-not-log",
              redirectTo: "/",
              ownerId: OWNER_ID,
            }),
          } as unknown as AuthUseCases["completeLogin"],
        }),
      },
    });
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: `/v1/auth/callback?code=${OAUTH_CODE}&state=${OAUTH_STATE}&id_token=${ID_TOKEN}`,
      cookies: { sms_oauth: "sealed-oauth-state" },
    });

    expect([302, 400, 500]).toContain(res.statusCode);
    expect(capture.lines.length).toBeGreaterThan(0);
    assertNeverLogged(capture.lines, [OAUTH_CODE, OAUTH_STATE, ID_TOKEN]);

    const incoming = capture.lines
      .map((line) => JSON.parse(line) as { msg?: string; req?: { url?: string } })
      .find((row) => row.msg === "incoming request");
    expect(incoming?.req?.url).toContain(REDACT_CENSOR);
    expect(incoming?.req?.url).not.toContain(OAUTH_CODE);
  });

  it("does not log request bodies on infrastructure error paths", async () => {
    const capture = createLogCapture();
    const config = loadConfig({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "8080",
      LOG_LEVEL: "info",
      DEVICE_API_PUBLIC_URL: "https://sms.example",
    });

    app = await buildApp(config, {
      pool: {} as Pool,
      loggerDestination: capture,
      auth: { config: null, skipDiscovery: true, useCases: emptyAuthUseCases() },
      deviceUseCases: emptyDeviceUseCases({
        resolveDeviceAuth: {
          execute: async () => ({
            device: {
              deviceId: DEVICE_ID,
              ownerId: OWNER_ID,
              status: "active" as const,
              publicKey: "pk",
            },
          }),
        } as unknown as DeviceUseCases["resolveDeviceAuth"],
        ingestMessageBatch: {
          execute: async () => {
            throw Object.assign(new InfrastructureError("ingest failed"), {
              body: { messages: [{ body: ERR_BODY }] },
            });
          },
        } as unknown as DeviceUseCases["ingestMessageBatch"],
      }),
    });
    await app.ready();

    // Also exercise the err serializer via an explicit log of a payload-bearing error.
    app.log.error(
      {
        err: Object.assign(new Error("validation"), {
          body: { messages: [{ body: ERR_BODY }] },
          params: [ERR_BODY],
        }),
      },
      "forced error-path check",
    );

    const res = await app.inject({
      method: "POST",
      url: "/v1/messages:batch",
      headers: {
        "content-type": "application/json",
        "x-device-id": DEVICE_ID,
        "x-timestamp": "1700000000",
        "x-nonce": "dGVzdC1ub25jZS0xMjM0NTY",
        "x-content-sha256": "a".repeat(64),
        "x-signature": "b".repeat(86),
      },
      payload: {
        messages: [{ device_msg_id: "m1", sender: "+15551234567", body: ERR_BODY }],
      },
    });

    expect(res.statusCode).toBe(500);
    assertNeverLogged(capture.lines, [ERR_BODY]);
  });
});
