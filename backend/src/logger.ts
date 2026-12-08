import pino, { type Logger, type LoggerOptions } from "pino";

/**
 * Query-string keys whose values must never appear in logged URLs
 * (OIDC callback, token redirects, pairing deep links).
 */
export const SENSITIVE_QUERY_KEYS = [
  "code",
  "state",
  "id_token",
  "access_token",
  "refresh_token",
  "token",
  "client_secret",
  "pairing_code",
  "session",
] as const;

const SENSITIVE_QUERY_KEY_SET = new Set<string>(SENSITIVE_QUERY_KEYS.map((k) => k.toLowerCase()));

/**
 * Paths whose values must never appear in logs (message bodies, secrets,
 * pairing material, signatures). Redaction uses pino's path syntax.
 */
export const REDACT_PATHS = [
  // SMS / message bodies (plain + nested request/response/job shapes)
  "body",
  "text",
  "message",
  "messages",
  "messages[*].body",
  "messages[*].text",
  "plaintext",
  "content",
  "req.body",
  "req.body.messages",
  "req.body.messages[*].body",
  "req.body.messages[*].text",
  "res.body",
  "data.body",
  "data.text",
  "data.message",
  "data.messages",
  "data.messages[*].body",
  "err.body",
  "err.text",
  "err.data",
  "err.params",
  "err.meta",
  "cause.body",
  "cause.text",

  // Ciphertext / envelope keys
  "bodyCiphertext",
  "body_ciphertext",
  "ciphertext",
  "wrappedDek",
  "wrapped_dek",
  "dek",
  "DEK",
  "kek",
  "KEK",
  "KEK_FILE",
  "ENCRYPTION_KEY",

  // Authorization + cookies
  "authorization",
  "Authorization",
  "headers.authorization",
  'headers["authorization"]',
  "req.headers.authorization",
  'req.headers["authorization"]',
  "cookie",
  "Cookie",
  "cookies",
  "headers.cookie",
  'headers["cookie"]',
  "req.headers.cookie",
  'req.headers["cookie"]',
  "set-cookie",
  'headers["set-cookie"]',
  'res.headers["set-cookie"]',

  // Device request signing material
  "signature",
  "X-Signature",
  'headers["x-signature"]',
  'req.headers["x-signature"]',
  "x-nonce",
  'headers["x-nonce"]',
  'req.headers["x-nonce"]',
  "public_key",
  "publicKey",

  // OIDC + session/token secrets
  "OIDC_CLIENT_SECRET",
  "client_secret",
  "clientSecret",
  "id_token",
  "access_token",
  "refresh_token",
  "code",
  "state",
  "token",
  "secret",
  "sessionId",
  "session_id",
  "csrfToken",
  "csrf_token",
  "sealedState",
  "sealed_state",
  "query.code",
  "query.state",
  "query.id_token",
  "query.access_token",
  "query.refresh_token",
  "req.query.code",
  "req.query.state",
  "req.query.id_token",
  "req.query.access_token",
  "req.query.refresh_token",

  // Pairing
  "pairing_code",
  "pairingCode",
  "qr_payload",
  "qrPayload",

  // DB URLs / passwords
  "DATABASE_URL",
  "MIGRATE_DATABASE_URL",
  "SMS_APP_PASSWORD",
  "password",
  "connectionString",
  "connection_string",

  // API keys + Cloudflare Access
  "LLM_API_KEY",
  "apiKey",
  "api_key",
  "CF_ACCESS_CLIENT_SECRET",
  "DEVICE_CF_ACCESS_CLIENT_SECRET",
  "AGENT_CF_ACCESS_CLIENT_SECRET",
  "cf-access-client-secret",
  'headers["cf-access-client-secret"]',
  'req.headers["cf-access-client-secret"]',
  "access_headers",
  "accessHeaders",
] as const;

export const REDACT_CENSOR = "[REDACTED]";

/**
 * Strip sensitive query-string values from a request URL before it is bound
 * into log context. Path and non-sensitive params are preserved.
 */
export function sanitizeUrl(url: string | undefined | null): string | undefined {
  if (url == null || url === "") {
    return url === "" ? "" : undefined;
  }
  const q = url.indexOf("?");
  if (q === -1) {
    return url;
  }
  const path = url.slice(0, q);
  const params = new URLSearchParams(url.slice(q + 1));
  const parts: string[] = [];
  let changed = false;
  for (const [key, value] of params.entries()) {
    if (SENSITIVE_QUERY_KEY_SET.has(key.toLowerCase())) {
      // Keep the censor literal (do not percent-encode) so log lines stay greppable.
      parts.push(`${encodeURIComponent(key)}=${REDACT_CENSOR}`);
      changed = true;
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    }
  }
  if (!changed) {
    return url;
  }
  return parts.length > 0 ? `${path}?${parts.join("&")}` : path;
}

function serializeReq(req: {
  method?: unknown;
  url?: unknown;
  headers?: unknown;
  remoteAddress?: unknown;
}): Record<string, unknown> {
  const headers = req.headers as Record<string, unknown> | undefined;
  return {
    method: typeof req.method === "string" ? req.method : undefined,
    url: sanitizeUrl(typeof req.url === "string" ? req.url : undefined),
    host: typeof headers?.host === "string" ? headers.host : undefined,
    remoteAddress: typeof req.remoteAddress === "string" ? req.remoteAddress : undefined,
  };
}

function serializeRes(res: { statusCode?: unknown }): Record<string, unknown> {
  return {
    statusCode: typeof res.statusCode === "number" ? res.statusCode : undefined,
  };
}

/**
 * Keep type/message/stack/code only — drop custom props that may embed
 * request bodies, SQL params, or other secrets. Handlers often pass a bare
 * string in `{ err }`; accept that without throwing.
 */
function serializeErr(err: unknown): Record<string, unknown> | string {
  if (err == null) {
    return { message: String(err) };
  }
  if (typeof err === "string") {
    return err;
  }
  const base = pino.stdSerializers.err(err as Error);
  if (!base || typeof base !== "object") {
    return { message: String(err) };
  }
  const out: Record<string, unknown> = {
    type: base.type,
    message: base.message,
    stack: base.stack,
  };
  const code = (base as { code?: unknown }).code;
  if (code !== undefined) {
    out.code = code;
  }
  const statusCode = (base as { statusCode?: unknown }).statusCode;
  if (statusCode !== undefined) {
    out.statusCode = statusCode;
  }
  return out;
}

export function buildLoggerOptions(level: string): LoggerOptions {
  return {
    level,
    redact: {
      paths: [...REDACT_PATHS],
      censor: REDACT_CENSOR,
    },
    serializers: {
      // Never dump full request/response payloads or headers via defaults.
      req: serializeReq,
      res: serializeRes,
      err: serializeErr,
    },
  };
}

export function createLogger(level: string): Logger {
  return pino(buildLoggerOptions(level));
}
