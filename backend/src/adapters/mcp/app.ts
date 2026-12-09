import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { toFastifyTrustProxy } from "../../config.js";
import { buildLoggerOptions, isProbePath, sanitizeUrl } from "../../logger.js";
import { GatewayApiClient } from "./api-client.js";
import {
  isOriginAllowed,
  MCP_WWW_AUTHENTICATE,
  parseMcpBearerAuthorization,
  verifyPatViaApi,
  type McpAuthSuccess,
} from "./auth.js";
import type { McpConfig } from "./config.js";
import { createMcpServer } from "./create-mcp-server.js";
import {
  createInMemoryFixedWindowRateLimiter,
  mcpIpRateLimitBucketKey,
  mcpPatRateLimitBucketKey,
  rateLimitHeaders,
  type McpRateLimiter,
  type RateLimitDecision,
} from "./rate-limit.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set in onRequest after local bearer format gate (before body parse). */
    mcpAuth?: McpAuthSuccess;
  }
}

export type BuildMcpAppOptions = {
  /** Override API client (tests). */
  apiClient?: GatewayApiClient;
  /** Override per-token rate limiter (tests). Created only after a successful probe. */
  rateLimiter?: McpRateLimiter;
  /** Override per-IP pre-auth / failed-probe limiter (tests). */
  ipRateLimiter?: McpRateLimiter;
  /** Test-only destination that receives newline-delimited JSON log lines. */
  loggerDestination?: { write(chunk: string): void };
  /**
   * Optional readiness check (tests / future deps). On throw, logs at warn and
   * returns 503 — success responses stay `{ status: "ready" }`.
   */
  readyCheck?: () => Promise<void>;
};

export async function buildMcpApp(
  config: McpConfig,
  options: BuildMcpAppOptions = {},
): Promise<FastifyInstance> {
  const loggerOptions = buildLoggerOptions(config.LOG_LEVEL);
  const app = Fastify({
    logger: options.loggerDestination
      ? { ...loggerOptions, stream: options.loggerDestination }
      : loggerOptions,
    logController: new LogController({
      disableRequestLogging: (request) => isProbePath(request.url),
    }),
    requestIdHeader: "x-request-id",
    bodyLimit: config.bodyLimitBytes,
    trustProxy: toFastifyTrustProxy(config.trustProxy),
    requestTimeout: config.requestTimeoutMs,
    // Keep connectionTimeout above requestTimeout so handlers can finish cleanly.
    connectionTimeout: config.requestTimeoutMs + 5_000,
  });

  app.addHook("onRequest", async (request) => {
    request.log = request.log.child({
      req: {
        method: request.method,
        url: sanitizeUrl(request.url),
      },
    });
  });

  const api =
    options.apiClient ??
    new GatewayApiClient({
      baseUrl: config.apiInternalUrl,
      timeoutMs: config.upstreamTimeoutMs,
    });
  const tokenRateLimiter =
    options.rateLimiter ??
    createInMemoryFixedWindowRateLimiter({ maxBuckets: config.rateLimitMaxBuckets });
  const ipRateLimiter =
    options.ipRateLimiter ??
    createInMemoryFixedWindowRateLimiter({ maxBuckets: config.rateLimitMaxBuckets });

  app.get("/healthz", async () => ({ status: "ok" }));
  app.get("/readyz", async (_request, reply) => {
    if (!options.readyCheck) {
      return { status: "ready" };
    }
    try {
      await options.readyCheck();
      return reply.send({ status: "ready" });
    } catch (err) {
      // disableRequestLogging suppresses Fastify's automatic error lines for
      // probe paths — log the failure on the root logger explicitly.
      app.log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "readiness check failed",
      );
      return reply.code(503).type("application/json").send({ status: "not_ready" });
    }
  });

  app.route({
    method: ["GET", "DELETE"],
    url: "/mcp",
    handler: async (_request, reply) => {
      return reply
        .code(405)
        .header("allow", "POST")
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Method not allowed." },
          id: null,
        });
    },
  });

  /**
   * M3 + STH-108: Origin + bearer format before body parse.
   * Missing/malformed Authorization → IP rate limit, then 401 with
   * WWW-Authenticate: Bearer and no body consumption.
   * Per-token buckets are NOT created here — only after a successful probe.
   */
  app.addHook("onRequest", async (request, reply) => {
    if (request.method !== "POST" || !isMcpPath(request.url)) {
      return;
    }

    if (!isOriginAllowed(headerString(request.headers.origin), config.allowedOrigins)) {
      drainRequest(request);
      return reply
        .code(403)
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Origin not allowed" },
          id: null,
        });
    }

    const parsed = parseMcpBearerAuthorization(headerString(request.headers.authorization));
    if (!parsed) {
      const clientIp = request.ip?.trim() || "127.0.0.1";
      const limited = consumeIpLimit(ipRateLimiter, config, clientIp);
      if (!limited.allowed) {
        drainRequest(request);
        return sendRateLimited(reply, limited);
      }
      drainRequest(request);
      return sendUnauthorized(reply);
    }

    request.mcpAuth = parsed;
  });

  app.post("/mcp", async (request, reply) => {
    const parsed = request.mcpAuth;
    if (!parsed) {
      // onRequest should always set this for POSTs with a body; fail closed.
      return sendUnauthorized(reply);
    }

    // Empty / missing body with a valid PAT → 400 (not 401).
    if (request.body === undefined || request.body === null || request.body === "") {
      return reply
        .code(400)
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32700, message: "Invalid request body" },
          id: null,
        });
    }

    const clientIp = request.ip?.trim() || "127.0.0.1";
    const authFailure = await verifyPatViaApi({
      api,
      authorization: parsed.authorization,
      clientIp,
      ...(request.raw.aborted ? { signal: AbortSignal.abort() } : {}),
    });
    if (authFailure) {
      // Failed probe: count against the IP limiter (STH-108), never create a PAT bucket.
      const limited = consumeIpLimit(ipRateLimiter, config, clientIp);
      if (!limited.allowed) {
        return sendRateLimited(reply, limited);
      }
      if (authFailure.wwwAuthenticate) {
        void reply.header("www-authenticate", authFailure.wwwAuthenticate);
      }
      return reply
        .code(authFailure.status)
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32000, message: authFailure.detail },
          id: null,
        });
    }

    // Successful probe: only now create/keep a per-token bucket.
    const token = parsed.authorization.slice("Bearer ".length);
    const tokenDecision = tokenRateLimiter.consume(
      mcpPatRateLimitBucketKey(token),
      config.rateLimitPerToken,
      config.rateLimitWindowSec,
    );
    if (!tokenDecision.allowed) {
      return sendRateLimited(reply, tokenDecision);
    }

    // Per-request tool context: forward THIS caller's Authorization only.
    const server = createMcpServer({
      api,
      authorization: parsed.authorization,
      clientIp,
      ...(request.raw.aborted ? { signal: AbortSignal.abort() } : {}),
    });
    // Stateless: omit sessionIdGenerator (exactOptionalPropertyTypes forbids
    // explicitly passing `undefined` for an optional `() => string` field).
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);
      // SDK writes to the Node ServerResponse directly.
      reply.hijack();
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (err) {
      request.log.error(
        { err: err instanceof Error ? err.message : "mcp_handler_error" },
        "mcp request failed",
      );
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(400, { "content-type": "application/json" });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32600, message: "Invalid request" },
            id: null,
          }),
        );
      }
    } finally {
      try {
        await transport.close();
      } catch {
        /* ignore */
      }
      try {
        await server.close();
      } catch {
        /* ignore */
      }
    }
  });

  // Fastify 413 → JSON-RPC-ish body without leaking request content.
  app.setErrorHandler(async (error, request, reply) => {
    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 400;

    if (statusCode === 413) {
      return reply
        .code(413)
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Request body too large" },
          id: null,
        });
    }

    // Never turn unexpected handler bugs into opaque 500s for bad client input
    // classification: validation / parse errors stay 4xx.
    const code = (error as { code?: unknown }).code;
    if (
      statusCode >= 400 &&
      statusCode < 500 &&
      (code === "FST_ERR_CTP_BODY_TOO_LARGE" ||
        code === "FST_ERR_CTP_INVALID_MEDIA_TYPE" ||
        code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
        code === "FST_ERR_CTP_INVALID_JSON_BODY")
    ) {
      return reply
        .code(statusCode === 413 ? 413 : 400)
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32700, message: "Invalid request body" },
          id: null,
        });
    }

    request.log.error(
      { err: error instanceof Error ? error.message : "unhandled_error", statusCode },
      "mcp unhandled error",
    );
    if (!reply.sent) {
      return reply
        .code(statusCode >= 400 && statusCode < 600 ? statusCode : 400)
        .type("application/json")
        .send({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Request failed" },
          id: null,
        });
    }
  });

  return app;
}

function consumeIpLimit(
  ipRateLimiter: McpRateLimiter,
  config: McpConfig,
  clientIp: string,
): RateLimitDecision {
  return ipRateLimiter.consume(
    mcpIpRateLimitBucketKey(clientIp),
    config.rateLimitPerIp,
    config.rateLimitIpWindowSec,
  );
}

function sendRateLimited(reply: FastifyReply, decision: RateLimitDecision) {
  const headers = rateLimitHeaders(decision);
  for (const [key, value] of Object.entries(headers)) {
    void reply.header(key, value);
  }
  return reply
    .code(429)
    .header("retry-after", String(decision.retryAfterSec))
    .type("application/json")
    .send({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Rate limited" },
      id: null,
    });
}

function sendUnauthorized(reply: FastifyReply) {
  return reply
    .code(401)
    .header("www-authenticate", MCP_WWW_AUTHENTICATE)
    .type("application/json")
    .send({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Unauthorized" },
      id: null,
    });
}

function isMcpPath(url: string): boolean {
  const path = url.split("?", 1)[0] ?? url;
  return path === "/mcp";
}

function drainRequest(request: FastifyRequest): void {
  // Ensure a rejected early response does not wait on an unread / endless body.
  try {
    request.raw.resume();
  } catch {
    /* ignore */
  }
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

/** Exposed for tests that need a typed request shape. */
export type McpFastifyRequest = FastifyRequest;
