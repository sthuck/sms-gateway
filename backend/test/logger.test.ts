import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  PROBE_PATHS,
  REDACT_CENSOR,
  buildLoggerOptions,
  isProbePath,
  sanitizeUrl,
} from "../src/logger.js";

function captureLog(logFn: (logger: pino.Logger) => void): string[] {
  const lines: string[] = [];
  const logger = pino(buildLoggerOptions("info"), {
    write(chunk: string) {
      lines.push(chunk);
    },
  });
  logFn(logger);
  return lines;
}

describe("logger redaction", () => {
  it("recognizes probe paths with or without query strings", () => {
    expect(PROBE_PATHS).toEqual(["/healthz", "/readyz"]);
    expect(isProbePath("/healthz")).toBe(true);
    expect(isProbePath("/readyz")).toBe(true);
    expect(isProbePath("/readyz?fresh=1")).toBe(true);
    expect(isProbePath("/v1/devices")).toBe(false);
    expect(isProbePath("/mcp")).toBe(false);
    expect(isProbePath("/healthz/extra")).toBe(false);
  });

  it("redacts message body fields", () => {
    const lines = captureLog((logger) => {
      logger.info({ body: "Your code is 123456", sender: "+15551234567" }, "ingest");
    });

    expect(lines.length).toBeGreaterThan(0);
    const parsed = JSON.parse(lines[0]!) as { body?: string; sender?: string };
    expect(parsed.body).toBe(REDACT_CENSOR);
    expect(parsed.sender).toBe(REDACT_CENSOR);
  });

  it("redacts Cloudflare Access secrets, access_headers, and qr_payload fields", () => {
    const lines = captureLog((logger) => {
      logger.info(
        {
          CF_ACCESS_CLIENT_SECRET: "shared-sec",
          DEVICE_CF_ACCESS_CLIENT_SECRET: "dev-sec",
          AGENT_CF_ACCESS_CLIENT_SECRET: "agent-sec",
          "cf-access-client-secret": "hdr-sec",
          headers: {
            "cf-access-client-secret": "nested-hdr-sec",
            host: "sms.example",
          },
          req: {
            headers: {
              "cf-access-client-secret": "req-hdr-sec",
            },
          },
          access_headers: { "CF-Access-Client-Secret": "snake-sec" },
          accessHeaders: { "CF-Access-Client-Secret": "camel-sec" },
          qr_payload: "smsgw://pair?code=AAAA-BBBB&headers=secret",
          qrPayload: "smsgw://pair?code=AAAA-BBBB&headers=secret2",
          safe_id: "keep-me",
        },
        "cf access audit",
      );
    });

    expect(lines).toHaveLength(1);
    const raw = lines[0]!;
    expect(raw).not.toContain("shared-sec");
    expect(raw).not.toContain("dev-sec");
    expect(raw).not.toContain("agent-sec");
    expect(raw).not.toContain("hdr-sec");
    expect(raw).not.toContain("snake-sec");
    expect(raw).not.toContain("camel-sec");
    expect(raw).not.toContain("smsgw://pair");

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed.CF_ACCESS_CLIENT_SECRET).toBe(REDACT_CENSOR);
    expect(parsed.DEVICE_CF_ACCESS_CLIENT_SECRET).toBe(REDACT_CENSOR);
    expect(parsed.AGENT_CF_ACCESS_CLIENT_SECRET).toBe(REDACT_CENSOR);
    expect(parsed["cf-access-client-secret"]).toBe(REDACT_CENSOR);
    expect((parsed.headers as Record<string, unknown>)["cf-access-client-secret"]).toBe(
      REDACT_CENSOR,
    );
    expect(parsed.access_headers).toBe(REDACT_CENSOR);
    expect(parsed.accessHeaders).toBe(REDACT_CENSOR);
    expect(parsed.qr_payload).toBe(REDACT_CENSOR);
    expect(parsed.qrPayload).toBe(REDACT_CENSOR);
    expect(parsed.safe_id).toBe("keep-me");
  });

  it("redacts auth headers, cookies, OIDC secrets, tokens, DB URLs, and keys", () => {
    const lines = captureLog((logger) => {
      logger.info(
        {
          authorization: "Bearer smsg_pat_uuid_SUPERSECRET",
          cookie: "sms_session=SESSIONSECRET; sms_csrf=CSRFSECRET",
          "set-cookie": "sms_session=SESSIONSECRET; Path=/",
          OIDC_CLIENT_SECRET: "oidc-client-secret-value",
          client_secret: "client-secret-value",
          clientSecret: "clientSecretValue",
          code: "oauth-auth-code",
          state: "oauth-state",
          id_token: "id.token.value",
          access_token: "access.token.value",
          refresh_token: "refresh.token.value",
          pairing_code: "AAAA-BBBB",
          token: "smsg_pat_uuid_PLAINTEXT",
          secret: "plaintext-secret",
          DATABASE_URL: "postgres://sms:dbpass@localhost/sms",
          SMS_APP_PASSWORD: "sms_app_password",
          password: "db-password",
          KEK: "kek-bytes",
          dek: "dek-bytes",
          body_ciphertext: "cipherblob",
          ciphertext: "cipherblob2",
          safe_route: "/v1/messages",
        },
        "secrets audit",
      );
    });

    const raw = lines[0]!;
    for (const leak of [
      "SUPERSECRET",
      "SESSIONSECRET",
      "CSRFSECRET",
      "oidc-client-secret-value",
      "client-secret-value",
      "clientSecretValue",
      "oauth-auth-code",
      "oauth-state",
      "id.token.value",
      "access.token.value",
      "refresh.token.value",
      "AAAA-BBBB",
      "PLAINTEXT",
      "plaintext-secret",
      "dbpass",
      "sms_app_password",
      "db-password",
      "kek-bytes",
      "dek-bytes",
      "cipherblob",
      "cipherblob2",
    ]) {
      expect(raw, `expected not to contain ${leak}`).not.toContain(leak);
    }
    expect(JSON.parse(raw).safe_route).toBe("/v1/messages");
  });

  it("sanitizes sensitive query params in URLs and req serializer", () => {
    expect(sanitizeUrl("/v1/messages")).toBe("/v1/messages");
    expect(sanitizeUrl("/v1/auth/callback?code=SECRET&state=STATE&foo=1")).toBe(
      `/v1/auth/callback?code=${REDACT_CENSOR}&state=${REDACT_CENSOR}&foo=${REDACT_CENSOR}`,
    );
    expect(
      sanitizeUrl("/v1/messages?q=123456&sender=%2B972501234567&limit=10&device_id=dev-1"),
    ).toBe(`/v1/messages?q=${REDACT_CENSOR}&sender=${REDACT_CENSOR}&limit=10&device_id=dev-1`);

    const lines = captureLog((logger) => {
      logger.info(
        {
          req: {
            method: "GET",
            url: "/v1/auth/callback?code=SECRETCODE&state=STATEVAL&id_token=IDTOK",
            headers: {
              authorization: "Bearer smsg_pat_x_SUPERPAT",
              cookie: "sms_session=SESSIONSECRET",
              host: "sms.example",
            },
            remoteAddress: "127.0.0.1",
          },
        },
        "incoming request",
      );
    });

    const raw = lines[0]!;
    expect(raw).not.toContain("SECRETCODE");
    expect(raw).not.toContain("STATEVAL");
    expect(raw).not.toContain("IDTOK");
    expect(raw).not.toContain("SUPERPAT");
    expect(raw).not.toContain("SESSIONSECRET");

    const parsed = JSON.parse(raw) as { req: Record<string, unknown> };
    expect(parsed.req.method).toBe("GET");
    expect(parsed.req.host).toBe("sms.example");
    expect(parsed.req).not.toHaveProperty("headers");
    expect(String(parsed.req.url)).toContain(REDACT_CENSOR);
  });

  it("err serializer drops embedded body/params while keeping message", () => {
    const err = Object.assign(new Error("infra boom"), {
      body: { messages: [{ body: "SMSBODYSECRET" }] },
      params: ["pwd-secret"],
      code: "ECONNRESET",
    });

    const lines = captureLog((logger) => {
      logger.error({ err }, "failed");
      logger.error({ err: "plain string err" }, "string form");
      logger.error({ err: null }, "null form");
    });

    expect(lines).toHaveLength(3);
    const raw = lines[0]!;
    expect(raw).not.toContain("SMSBODYSECRET");
    expect(raw).not.toContain("pwd-secret");
    const parsed = JSON.parse(raw) as { err: Record<string, unknown> };
    expect(parsed.err.message).toBe("infra boom");
    expect(parsed.err.code).toBe("ECONNRESET");
    expect(parsed.err).not.toHaveProperty("body");
    expect(parsed.err).not.toHaveProperty("params");
    expect(JSON.parse(lines[1]!).err).toBe("plain string err");
    expect(JSON.parse(lines[2]!).err).toEqual({ message: "null" });
  });
});
