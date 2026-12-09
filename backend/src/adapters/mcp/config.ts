import { z } from "zod";
import { parseCorsAllowedOrigins, parseTrustProxy, type TrustProxyOption } from "../../config.js";
import {
  DEFAULT_MCP_RATE_LIMIT_PER_TOKEN,
  DEFAULT_MCP_RATE_LIMIT_WINDOW_SEC,
} from "./rate-limit.js";

const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_PORT = 8081;

const urlSchema = z
  .string()
  .min(1)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  }, "must be an absolute http(s) URL");

const mcpEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(DEFAULT_PORT),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Public base URL of this MCP process (for logs / client docs). */
  MCP_PUBLIC_URL: urlSchema,
  /** Cluster-internal API base URL used for PAT probes and tools. */
  API_INTERNAL_URL: urlSchema,
  /** Comma-separated browser Origins allowed for DNS-rebinding protection. */
  MCP_ALLOWED_ORIGINS: z.string().optional().default(""),
  /**
   * Fastify trustProxy for request.ip before forwarding to the API.
   * Same grammar as the API TRUST_PROXY (see `parseTrustProxy`).
   * In production, boolean `true` is refused unless MCP_TRUSTED_PROXIES is set.
   */
  TRUST_PROXY: z.string().optional().default("false"),
  /**
   * Explicit trusted-proxy hop count or CIDR list (e.g. Cloudflare ranges).
   * When set, takes precedence over TRUST_PROXY. Required in production when
   * TRUST_PROXY would otherwise resolve to boolean `true`.
   */
  MCP_TRUSTED_PROXIES: z.string().optional().default(""),
  MCP_BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(DEFAULT_BODY_LIMIT_BYTES),
  MCP_UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_UPSTREAM_TIMEOUT_MS),
  MCP_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_REQUEST_TIMEOUT_MS),
  /** Per-token MCP request limit (covers every tool call, including search_stream). */
  MCP_RATE_LIMIT_PER_TOKEN: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_MCP_RATE_LIMIT_PER_TOKEN),
  MCP_RATE_LIMIT_WINDOW_SEC: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_MCP_RATE_LIMIT_WINDOW_SEC),
});

export type McpConfig = {
  NODE_ENV: "development" | "test" | "production";
  HOST: string;
  PORT: number;
  LOG_LEVEL: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  mcpPublicUrl: string;
  apiInternalUrl: string;
  allowedOrigins: string[];
  trustProxy: TrustProxyOption;
  bodyLimitBytes: number;
  upstreamTimeoutMs: number;
  requestTimeoutMs: number;
  rateLimitPerToken: number;
  rateLimitWindowSec: number;
};

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const parsed = mcpEnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid MCP configuration: ${details}`);
  }

  const data = parsed.data;
  const trustProxy = resolveMcpTrustProxy({
    nodeEnv: data.NODE_ENV,
    trustProxyRaw: data.TRUST_PROXY,
    trustedProxiesRaw: data.MCP_TRUSTED_PROXIES,
  });

  // Reuse the CORS origin splitter; empty → no browser Origins allowed.
  const allowedOrigins = parseCorsAllowedOrigins(data.MCP_ALLOWED_ORIGINS);
  for (const origin of allowedOrigins) {
    try {
      new URL(origin);
    } catch {
      throw new Error(
        `Invalid MCP configuration: MCP_ALLOWED_ORIGINS entry "${origin}" is not an absolute URL`,
      );
    }
  }

  return {
    NODE_ENV: data.NODE_ENV,
    HOST: data.HOST,
    PORT: data.PORT,
    LOG_LEVEL: data.LOG_LEVEL,
    mcpPublicUrl: trimTrailingSlash(data.MCP_PUBLIC_URL),
    apiInternalUrl: trimTrailingSlash(data.API_INTERNAL_URL),
    allowedOrigins,
    trustProxy,
    bodyLimitBytes: data.MCP_BODY_LIMIT_BYTES,
    upstreamTimeoutMs: data.MCP_UPSTREAM_TIMEOUT_MS,
    requestTimeoutMs: data.MCP_REQUEST_TIMEOUT_MS,
    rateLimitPerToken: data.MCP_RATE_LIMIT_PER_TOKEN,
    rateLimitWindowSec: data.MCP_RATE_LIMIT_WINDOW_SEC,
  };
}

/**
 * Resolve Fastify trustProxy for MCP (M1 / STH-93).
 *
 * - `MCP_TRUSTED_PROXIES` wins when non-empty (hop count or CIDR list).
 * - Otherwise `TRUST_PROXY` is used.
 * - Production refuses boolean `true` (every hop trusted) — require an explicit
 *   hop count or CIDR list so audit IPs cannot be forged via X-Forwarded-For.
 * - `TRUST_PROXY=false` keeps the socket peer as the audit IP.
 */
export function resolveMcpTrustProxy(input: {
  nodeEnv: string;
  trustProxyRaw: string | undefined;
  trustedProxiesRaw: string | undefined;
}): TrustProxyOption {
  const explicit = input.trustedProxiesRaw?.trim() ?? "";
  const raw = explicit.length > 0 ? explicit : (input.trustProxyRaw ?? "false");
  let trustProxy: TrustProxyOption;
  try {
    trustProxy = parseTrustProxy(raw);
  } catch (err) {
    const field = explicit.length > 0 ? "MCP_TRUSTED_PROXIES" : "TRUST_PROXY";
    throw new Error(
      `Invalid MCP configuration: ${field}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (trustProxy === true && input.nodeEnv === "production") {
    throw new Error(
      "Invalid MCP configuration: TRUST_PROXY=true is refused in production; " +
        "set MCP_TRUSTED_PROXIES (or TRUST_PROXY) to a hop count or CIDR list " +
        "(e.g. Cloudflare ranges), or set TRUST_PROXY=false to use the socket peer",
    );
  }

  return trustProxy;
}

function trimTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}
