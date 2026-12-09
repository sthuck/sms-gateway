import { z } from "zod";
import { parseCorsAllowedOrigins, parseTrustProxy, type TrustProxyOption } from "../../config.js";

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
  /** Public base URL of this MCP process (for logs / future client docs). */
  MCP_PUBLIC_URL: urlSchema,
  /** Cluster-internal API base URL used for PAT probes and (later) tools. */
  API_INTERNAL_URL: urlSchema,
  /** Comma-separated browser Origins allowed for DNS-rebinding protection. */
  MCP_ALLOWED_ORIGINS: z.string().optional().default(""),
  /**
   * Fastify trustProxy for request.ip before forwarding to the API.
   * Same grammar as the API TRUST_PROXY (see `parseTrustProxy`).
   */
  TRUST_PROXY: z.string().optional().default("false"),
  MCP_BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(DEFAULT_BODY_LIMIT_BYTES),
  MCP_UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_UPSTREAM_TIMEOUT_MS),
  MCP_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_REQUEST_TIMEOUT_MS),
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
  let trustProxy: TrustProxyOption;
  try {
    trustProxy = parseTrustProxy(data.TRUST_PROXY);
  } catch (err) {
    throw new Error(
      `Invalid MCP configuration: TRUST_PROXY: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (trustProxy === true && data.NODE_ENV === "production") {
    console.warn(
      "[mcp-config] TRUST_PROXY=true trusts every forwarded hop; prefer an explicit proxy IP/CIDR list",
    );
  }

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
  };
}

function trimTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}
