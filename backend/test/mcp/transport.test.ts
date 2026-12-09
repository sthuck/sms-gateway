import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest";
import { cruise, type ICruiseResult } from "dependency-cruiser";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMcpApp } from "../../src/adapters/mcp/app.js";
import { GatewayApiClient, PAT_PROBE_PATH } from "../../src/adapters/mcp/api-client.js";
import { loadMcpConfig, type McpConfig } from "../../src/adapters/mcp/config.js";
import { MCP_WWW_AUTHENTICATE } from "../../src/adapters/mcp/auth.js";
import type { FastifyInstance } from "fastify";

const VALID_PAT = "smsg_pat_550e8400-e29b-41d4-a716-446655440000_testsecret_value";
const VALID_AUTH = `Bearer ${VALID_PAT}`;

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const depcruiseConfig = require("../../.dependency-cruiser.cjs") as {
  forbidden: unknown[];
  options: Record<string, unknown>;
};

type ProbeHandler = (req: IncomingMessage, res: ServerResponse) => void;

function startStubApi(handler: ProbeHandler): Promise<{
  server: Server;
  baseUrl: string;
  port: number;
}> {
  const server = createServer((req, res) => {
    handler(req, res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind stub API"));
        return;
      }
      resolve({
        server,
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function mcpConfig(overrides: Partial<Record<string, string>> = {}): McpConfig {
  return loadMcpConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    HOST: "127.0.0.1",
    // Config PORT is unused when tests call listen({ port: 0 }).
    PORT: "18081",
    MCP_PUBLIC_URL: "http://127.0.0.1:8081",
    API_INTERNAL_URL: "http://127.0.0.1:9",
    MCP_ALLOWED_ORIGINS: "",
    MCP_UPSTREAM_TIMEOUT_MS: "500",
    MCP_BODY_LIMIT_BYTES: "1024",
    TRUST_PROXY: "false",
    ...overrides,
  });
}

async function listen(app: FastifyInstance): Promise<string> {
  const addr = await app.listen({ host: "127.0.0.1", port: 0 });
  if (typeof addr === "string") return addr;
  const a = app.server.address();
  if (!a || typeof a === "string") throw new Error("mcp test listen failed");
  return `http://127.0.0.1:${a.port}`;
}

describe("MCP streamable HTTP transport (STH-92)", () => {
  describe("auth challenges", () => {
    let app: FastifyInstance;

    beforeAll(async () => {
      app = await buildMcpApp(mcpConfig());
      await app.ready();
    });

    afterAll(async () => {
      await app.close();
    });

    it("returns 401 with exactly WWW-Authenticate: Bearer when Authorization is missing", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: { "content-type": "application/json" },
        payload: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.headers["www-authenticate"]).toBe(MCP_WWW_AUTHENTICATE);
      expect(String(res.headers["www-authenticate"])).not.toMatch(/resource_metadata/i);
      expect(String(res.headers["www-authenticate"])).not.toMatch(/scope=/i);
    });

    it("returns 401 with exactly WWW-Authenticate: Bearer for a malformed header", async () => {
      for (const authorization of [
        "Basic abc",
        "Bearer",
        "Bearer not-a-pat",
        "Bearer smsg_pat_notauuid_secret",
        "Bearer smsg_pat_",
      ]) {
        const res = await app.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            "content-type": "application/json",
            authorization,
          },
          payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        });
        expect(res.statusCode, authorization).toBe(401);
        expect(res.headers["www-authenticate"], authorization).toBe(MCP_WWW_AUTHENTICATE);
        expect(String(res.headers["www-authenticate"]), authorization).not.toMatch(
          /resource_metadata/i,
        );
      }
    });

    it("GET /mcp returns 405", async () => {
      const res = await app.inject({ method: "GET", url: "/mcp" });
      expect(res.statusCode).toBe(405);
      expect(res.headers.allow).toBe("POST");
    });

    it("DELETE /mcp returns 405", async () => {
      const res = await app.inject({ method: "DELETE", url: "/mcp" });
      expect(res.statusCode).toBe(405);
    });

    it("disallowed Origin returns 403", async () => {
      const locked = await buildMcpApp(
        mcpConfig({ MCP_ALLOWED_ORIGINS: "https://allowed.example.com" }),
      );
      try {
        await locked.ready();
        const res = await locked.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            "content-type": "application/json",
            authorization: VALID_AUTH,
            origin: "https://evil.example.com",
          },
          payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        });
        expect(res.statusCode).toBe(403);
      } finally {
        await locked.close();
      }
    });

    it("missing Origin is allowed through the origin gate (auth still required)", async () => {
      const locked = await buildMcpApp(
        mcpConfig({ MCP_ALLOWED_ORIGINS: "https://allowed.example.com" }),
      );
      try {
        await locked.ready();
        const res = await locked.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            "content-type": "application/json",
            // valid format so we pass the local gate and hit upstream (stubbed closed)
            authorization: VALID_AUTH,
          },
          payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        });
        // No Origin → origin allow; upstream unreachable → 503 (not 403).
        expect(res.statusCode).toBe(503);
      } finally {
        await locked.close();
      }
    });

    it("oversized body returns 413 when Authorization is present", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: {
          "content-type": "application/json",
          authorization: VALID_AUTH,
        },
        payload: "x".repeat(2048),
      });
      expect(res.statusCode).toBe(413);
    });

    it("M3: missing token returns 401 before body parse (oversized body still 401, not 413)", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: {
          "content-type": "application/json",
        },
        payload: "x".repeat(2048),
      });
      expect(res.statusCode).toBe(401);
      expect(res.headers["www-authenticate"]).toBe(MCP_WWW_AUTHENTICATE);
    });

    it("M3: never-ending body with no token still gets a fast 401", async () => {
      const listening = await buildMcpApp(mcpConfig());
      const baseUrl = await listen(listening);
      try {
        const url = new URL(`${baseUrl}/mcp`);
        const started = Date.now();
        const status = await new Promise<number>((resolve, reject) => {
          let settled = false;
          const state: { req?: ReturnType<typeof httpRequest> } = {};
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            state.req?.destroy();
            fn();
          };
          const timer = setTimeout(() => {
            finish(() => reject(new Error("401 did not arrive within 500ms")));
          }, 500);
          state.req = httpRequest(
            {
              hostname: url.hostname,
              port: url.port,
              path: url.pathname,
              method: "POST",
              headers: {
                "content-type": "application/json",
                // No Authorization — must 401 without waiting on the body.
                "transfer-encoding": "chunked",
              },
            },
            (res) => {
              res.resume();
              finish(() => resolve(res.statusCode ?? 0));
            },
          );
          state.req.on("error", (err) => {
            finish(() => reject(err));
          });
          // Write a first chunk then never end the request body.
          state.req.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"');
        });
        expect(status).toBe(401);
        expect(Date.now() - started).toBeLessThan(500);
      } finally {
        await listening.close();
      }
    });
  });

  describe("rate limits (STH-108)", () => {
    it("returns 429 with Retry-After after the per-token budget is exhausted (post-probe)", async () => {
      const stub = await startStubApi((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ streams: [] }));
      });
      const limited = await buildMcpApp(
        mcpConfig({
          API_INTERNAL_URL: stub.baseUrl,
          MCP_RATE_LIMIT_PER_TOKEN: "2",
          MCP_RATE_LIMIT_WINDOW_SEC: "60",
        }),
        {
          apiClient: new GatewayApiClient({ baseUrl: stub.baseUrl, timeoutMs: 200 }),
        },
      );
      try {
        await limited.ready();
        for (let i = 0; i < 2; i += 1) {
          const ok = await limited.inject({
            method: "POST",
            url: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: VALID_AUTH,
            },
            payload: { jsonrpc: "2.0", id: i, method: "tools/list", params: {} },
          });
          expect(ok.statusCode, `call ${i}`).toBe(200);
        }
        const denied = await limited.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: VALID_AUTH,
          },
          payload: { jsonrpc: "2.0", id: 99, method: "tools/list", params: {} },
        });
        expect(denied.statusCode).toBe(429);
        expect(denied.headers["retry-after"]).toBeTruthy();
        expect(Number(denied.headers["retry-after"])).toBeGreaterThan(0);
        expect(denied.headers["ratelimit-limit"]).toBe("2");
        expect(denied.json()).toMatchObject({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Rate limited" },
        });
      } finally {
        await limited.close();
        await closeServer(stub.server);
      }
    });

    it("failed-probe flood from one IP gets a uniform 429", async () => {
      const stub = await startStubApi((_req, res) => {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "unauthorized" }));
      });
      const limited = await buildMcpApp(
        mcpConfig({
          API_INTERNAL_URL: stub.baseUrl,
          MCP_RATE_LIMIT_PER_IP: "2",
          MCP_RATE_LIMIT_IP_WINDOW_SEC: "60",
        }),
        {
          apiClient: new GatewayApiClient({ baseUrl: stub.baseUrl, timeoutMs: 200 }),
        },
      );
      try {
        await limited.ready();
        for (let i = 0; i < 2; i += 1) {
          const pat = `smsg_pat_550e8400-e29b-41d4-a716-44665544000${i}_secret_value_${i}`;
          const res = await limited.inject({
            method: "POST",
            url: "/mcp",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${pat}`,
            },
            payload: { jsonrpc: "2.0", id: i, method: "tools/list", params: {} },
          });
          expect(res.statusCode, `probe ${i}`).toBe(401);
          expect(res.headers["www-authenticate"]).toBe(MCP_WWW_AUTHENTICATE);
        }
        const denied = await limited.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer smsg_pat_550e8400-e29b-41d4-a716-446655440099_other",
          },
          payload: { jsonrpc: "2.0", id: 99, method: "tools/list", params: {} },
        });
        expect(denied.statusCode).toBe(429);
        expect(denied.headers["retry-after"]).toBeTruthy();
        expect(denied.json()).toMatchObject({
          error: { message: "Rate limited" },
        });
      } finally {
        await limited.close();
        await closeServer(stub.server);
      }
    });

    it("empty body with a valid PAT returns 400 (not 401)", async () => {
      const stub = await startStubApi((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ streams: [] }));
      });
      const app = await buildMcpApp(mcpConfig({ API_INTERNAL_URL: stub.baseUrl }), {
        apiClient: new GatewayApiClient({ baseUrl: stub.baseUrl, timeoutMs: 200 }),
      });
      try {
        await app.ready();
        const res = await app.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: VALID_AUTH,
          },
          payload: "",
        });
        expect(res.statusCode).toBe(400);
        expect(res.headers["www-authenticate"]).toBeUndefined();
      } finally {
        await app.close();
        await closeServer(stub.server);
      }
    });
  });

  describe("upstream PAT forwarding", () => {
    let stub: Awaited<ReturnType<typeof startStubApi>>;
    let accepted = true;
    let lastAuth: string | undefined;
    let lastXff: string | undefined;
    let hang = false;
    let app: FastifyInstance;
    let baseUrl: string;

    beforeAll(async () => {
      stub = await startStubApi((req, res) => {
        lastAuth =
          typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
        lastXff =
          typeof req.headers["x-forwarded-for"] === "string"
            ? req.headers["x-forwarded-for"]
            : undefined;
        if (hang) {
          // Intentionally never respond — exercise upstream timeout.
          return;
        }
        if (req.url !== PAT_PROBE_PATH && !req.url?.startsWith("/v1/streams")) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (!accepted) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: "unauthorized" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ streams: [], next_cursor: null }));
      });

      const config = mcpConfig({
        API_INTERNAL_URL: stub.baseUrl,
        MCP_UPSTREAM_TIMEOUT_MS: "200",
        MCP_ALLOWED_ORIGINS: "https://allowed.example.com",
      });
      app = await buildMcpApp(config, {
        apiClient: new GatewayApiClient({
          baseUrl: stub.baseUrl,
          timeoutMs: 200,
        }),
      });
      baseUrl = await listen(app);
    });

    afterAll(async () => {
      await app.close();
      await closeServer(stub.server);
    });

    beforeEach(() => {
      accepted = true;
      hang = false;
      lastAuth = undefined;
      lastXff = undefined;
    });

    async function postMcp(body: unknown, headers: Record<string, string> = {}) {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: VALID_AUTH,
          ...headers,
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
      return { status: res.status, headers: res.headers, json, text };
    }

    it("valid PAT can initialize and tools/list", async () => {
      const init = await postMcp({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "sth-92-test", version: "0.0.0" },
        },
      });
      expect(init.status).toBe(200);
      expect(lastAuth).toBe(VALID_AUTH);
      expect(init.json).toMatchObject({
        jsonrpc: "2.0",
        id: 1,
        result: {
          serverInfo: { name: "sms-gateway" },
        },
      });

      const listed = await postMcp({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      expect(listed.status).toBe(200);
      const tools = (listed.json as { result?: { tools?: unknown[] } }).result?.tools;
      expect(Array.isArray(tools)).toBe(true);
      const names = tools!.map((t) => (t as { name?: string }).name);
      expect(names).toEqual(
        expect.arrayContaining(["list_streams", "get_stream_messages", "search_stream"]),
      );
      expect(names).not.toContain("ping");
    });

    it("revoked PAT gets 401 on the next call", async () => {
      accepted = true;
      const ok = await postMcp({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      });
      expect(ok.status).toBe(200);

      accepted = false;
      const denied = await postMcp({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("www-authenticate")).toBe(MCP_WWW_AUTHENTICATE);
    });

    it("forwards client IP via X-Forwarded-For", async () => {
      await postMcp(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { "x-forwarded-for": "203.0.113.9" },
      );
      // TRUST_PROXY=false on MCP → request.ip is the direct peer (loopback), not spoofed XFF.
      expect(lastXff).toMatch(/127\.0\.0\.1|::1|::ffff:127\.0\.0\.1/);
    });

    it("allowed Origin proceeds; upstream timeout returns 503", async () => {
      hang = true;
      const res = await postMcp(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { origin: "https://allowed.example.com" },
      );
      expect(res.status).toBe(503);
      expect(res.text).not.toContain(VALID_PAT);
    });
  });

  describe("log redaction", () => {
    it("captured logs never contain the token or Authorization header", async () => {
      const lines: string[] = [];
      const stub = await startStubApi((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ streams: [], next_cursor: null }));
      });
      const app = await buildMcpApp(
        mcpConfig({
          API_INTERNAL_URL: stub.baseUrl,
          LOG_LEVEL: "info",
        }),
        {
          apiClient: new GatewayApiClient({
            baseUrl: stub.baseUrl,
            timeoutMs: 500,
          }),
          loggerDestination: {
            write(chunk: string) {
              lines.push(chunk);
            },
          },
        },
      );
      try {
        const baseUrl = await listen(app);
        await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: VALID_AUTH,
            "cf-access-client-secret": "should-not-appear",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {},
          }),
        });
      } finally {
        await app.close();
        await closeServer(stub.server);
      }

      const blob = lines.join("");
      expect(blob).not.toContain(VALID_PAT);
      expect(blob).not.toMatch(/Authorization\s*:/i);
      expect(blob).not.toContain("should-not-appear");
      expect(blob).not.toContain("smsg_pat_");
      expect(blob).not.toMatch(/cf-access-client-secret/i);
      expect(blob).not.toMatch(/CF-Access-Client-Secret/);
    });
  });

  describe("process boundaries", () => {
    it("starts (config + app) without DATABASE_URL", async () => {
      const previous = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      try {
        const config = loadMcpConfig({
          NODE_ENV: "test",
          LOG_LEVEL: "silent",
          MCP_PUBLIC_URL: "http://127.0.0.1:8081",
          API_INTERNAL_URL: "http://127.0.0.1:8080",
        });
        expect(process.env.DATABASE_URL).toBeUndefined();
        const app = await buildMcpApp(config, {
          apiClient: new GatewayApiClient({
            baseUrl: "http://127.0.0.1:9",
            timeoutMs: 50,
            fetchImpl: async () =>
              new Response(JSON.stringify({ streams: [], next_cursor: null }), {
                status: 200,
              }),
          }),
        });
        try {
          const health = await app.inject({ method: "GET", url: "/healthz" });
          expect(health.statusCode).toBe(200);
          const ready = await app.inject({ method: "GET", url: "/readyz" });
          expect(ready.statusCode).toBe(200);
        } finally {
          await app.close();
        }
      } finally {
        if (previous !== undefined) {
          process.env.DATABASE_URL = previous;
        }
      }
    });

    it("dependency-cruiser: mcp entry and adapters/mcp cannot import db-postgres", async () => {
      const result = await cruise(
        ["src/mcp.ts", "src/adapters/mcp"],
        {
          validate: true,
          ruleSet: { forbidden: depcruiseConfig.forbidden as never },
          ...depcruiseConfig.options,
          baseDir: backendRoot,
          outputType: "json",
        },
        { bustTheCache: true },
      );
      const output = typeof result.output === "string" ? JSON.parse(result.output) : result.output;
      const summary = (output as ICruiseResult).summary;
      const dbViolations = summary.violations.filter((v) => v.rule.name === "mcp-no-db");
      expect(dbViolations, JSON.stringify(dbViolations, null, 2)).toEqual([]);
    });
  });
});

describe("GatewayApiClient", () => {
  it("maps upstream timeout to GatewayApiError timeout", async () => {
    const stub = await startStubApi(() => {
      /* hang */
    });
    try {
      const client = new GatewayApiClient({
        baseUrl: stub.baseUrl,
        timeoutMs: 50,
      });
      await expect(
        client.assertPatAllowed({
          authorization: VALID_AUTH,
          clientIp: "203.0.113.10",
        }),
      ).rejects.toMatchObject({ kind: "timeout", name: "GatewayApiError" });
    } finally {
      // Force-close hanging connections.
      stub.server.closeAllConnections?.();
      await closeServer(stub.server);
    }
  });

  it("sends Authorization and X-Forwarded-For on the probe", async () => {
    let seenAuth = "";
    let seenXff = "";
    const stub = await startStubApi((req, res) => {
      seenAuth = String(req.headers.authorization ?? "");
      seenXff = String(req.headers["x-forwarded-for"] ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    try {
      const client = new GatewayApiClient({ baseUrl: stub.baseUrl, timeoutMs: 500 });
      await client.assertPatAllowed({
        authorization: VALID_AUTH,
        clientIp: "198.51.100.4",
      });
      expect(seenAuth).toBe(VALID_AUTH);
      expect(seenXff).toBe("198.51.100.4");
    } finally {
      await closeServer(stub.server);
    }
  });
});
