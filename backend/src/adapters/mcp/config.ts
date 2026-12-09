import { z } from "zod";
import ipaddr from "ipaddr.js";
import {
  isProxyAddress,
  parseCorsAllowedOrigins,
  parseTrustProxy,
  type TrustProxyOption,
} from "../../config.js";
import {
  DEFAULT_MCP_RATE_LIMIT_IP_WINDOW_SEC,
  DEFAULT_MCP_RATE_LIMIT_MAX_BUCKETS,
  DEFAULT_MCP_RATE_LIMIT_PER_IP,
  DEFAULT_MCP_RATE_LIMIT_PER_TOKEN,
  DEFAULT_MCP_RATE_LIMIT_WINDOW_SEC,
} from "./rate-limit.js";

const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_PORT = 8081;
/** Max trusted hop count allowed in production (catch-all hop counts refused). */
export const MCP_MAX_TRUST_PROXY_HOPS = 5;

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
  // Unset is handled below so production trust checks fail closed.
  NODE_ENV: z.enum(["development", "test", "production"]).optional(),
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
   * In production (or when NODE_ENV is unset), catch-all trust is refused.
   */
  TRUST_PROXY: z.string().optional().default("false"),
  /**
   * Explicit trusted-proxy hop count or CIDR list (e.g. Cloudflare ranges).
   * When set, takes precedence over TRUST_PROXY.
   */
  MCP_TRUSTED_PROXIES: z.string().optional().default(""),
  MCP_BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(DEFAULT_BODY_LIMIT_BYTES),
  MCP_UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_UPSTREAM_TIMEOUT_MS),
  MCP_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_REQUEST_TIMEOUT_MS),
  /** Per-token MCP request limit after a successful PAT probe. */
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
  /** Pre-auth / failed-probe attempts per client IP. */
  MCP_RATE_LIMIT_PER_IP: z.coerce.number().int().positive().default(DEFAULT_MCP_RATE_LIMIT_PER_IP),
  MCP_RATE_LIMIT_IP_WINDOW_SEC: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_MCP_RATE_LIMIT_IP_WINDOW_SEC),
  MCP_RATE_LIMIT_MAX_BUCKETS: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_MCP_RATE_LIMIT_MAX_BUCKETS),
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
  rateLimitPerIp: number;
  rateLimitIpWindowSec: number;
  rateLimitMaxBuckets: number;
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
  // Unset NODE_ENV → treat as production for trust-proxy fail-closed checks.
  const nodeEnv: McpConfig["NODE_ENV"] = data.NODE_ENV ?? "production";

  const trustProxy = resolveMcpTrustProxy({
    nodeEnv,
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
    NODE_ENV: nodeEnv,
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
    rateLimitPerIp: data.MCP_RATE_LIMIT_PER_IP,
    rateLimitIpWindowSec: data.MCP_RATE_LIMIT_IP_WINDOW_SEC,
    rateLimitMaxBuckets: data.MCP_RATE_LIMIT_MAX_BUCKETS,
  };
}

/**
 * Resolve Fastify trustProxy for MCP (M1 / STH-93 / review M2).
 *
 * - `MCP_TRUSTED_PROXIES` wins when non-empty (hop count or CIDR list).
 * - Otherwise `TRUST_PROXY` is used.
 * - Production (and unset NODE_ENV) refuses catch-all trust: boolean `true`,
 *   hop counts above `MCP_MAX_TRUST_PROXY_HOPS`, and `/0` CIDRs.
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

  const enforce =
    input.nodeEnv === "production" || input.nodeEnv === "" || input.nodeEnv === undefined;
  if (enforce) {
    assertSafeProductionTrustProxy(trustProxy);
  }

  return trustProxy;
}

export function assertSafeProductionTrustProxy(trustProxy: TrustProxyOption): void {
  if (trustProxy === true) {
    throw new Error(
      "Invalid MCP configuration: TRUST_PROXY=true is refused in production; " +
        "set MCP_TRUSTED_PROXIES (or TRUST_PROXY) to a hop count (1.." +
        `${MCP_MAX_TRUST_PROXY_HOPS}) or a non-catch-all CIDR list ` +
        "(e.g. Cloudflare ranges), or set TRUST_PROXY=false to use the socket peer",
    );
  }
  if (typeof trustProxy === "number" && trustProxy > MCP_MAX_TRUST_PROXY_HOPS) {
    throw new Error(
      `Invalid MCP configuration: TRUST_PROXY hop count ${trustProxy} exceeds max ` +
        `${MCP_MAX_TRUST_PROXY_HOPS} in production`,
    );
  }
  const cidrs = Array.isArray(trustProxy)
    ? trustProxy
    : typeof trustProxy === "string"
      ? [trustProxy]
      : [];
  for (const entry of cidrs) {
    if (!isProxyAddress(entry)) {
      throw new Error(
        `Invalid MCP configuration: TRUST_PROXY entry "${entry}" is not a valid IP/CIDR`,
      );
    }
    let catchAll: boolean;
    try {
      catchAll = isCatchAllCidr(entry);
    } catch (err) {
      throw new Error(
        `Invalid MCP configuration: TRUST_PROXY entry "${entry}" is not a valid IP/CIDR` +
          (err instanceof Error ? `: ${err.message}` : ""),
      );
    }
    if (catchAll) {
      throw new Error(
        `Invalid MCP configuration: TRUST_PROXY catch-all CIDR "${entry}" is refused in production`,
      );
    }
  }
}

/**
 * True when a TRUST_PROXY IP/CIDR entry would trust every address.
 *
 * Parses with `ipaddr.js` (same family as Fastify's proxy-addr). Rejects:
 * - prefix length 0 (IPv4 or IPv6), including forms like `::0/0`, `10.0.0.0/0`
 * - bare unspecified addresses `0.0.0.0` and `::`
 * - any other entry whose mask covers the entire address space
 *
 * Invalid IP/CIDR strings throw so MCP startup fails closed with a clear message.
 */
export function isCatchAllCidr(entry: string): boolean {
  const trimmed = entry.trim();
  if (trimmed.length === 0) {
    throw new Error("empty IP/CIDR entry");
  }

  try {
    if (trimmed.includes("/")) {
      const [, prefix] = ipaddr.parseCIDR(trimmed);
      // /0 covers the entire address space for both IPv4 and IPv6.
      return prefix === 0;
    }

    const addr = ipaddr.parse(trimmed);
    // Bare unspecified addresses are treated as catch-all (no useful proxy peer).
    return addr.toByteArray().every((octet) => octet === 0);
  } catch (err) {
    throw new Error(
      `invalid IP/CIDR "${trimmed}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function trimTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}
