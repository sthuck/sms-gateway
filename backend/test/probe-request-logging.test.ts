import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { buildMcpApp } from "../src/adapters/mcp/app.js";
import { loadMcpConfig } from "../src/adapters/mcp/config.js";
import { buildApp } from "../src/composition/build-app.js";
import { loadConfig } from "../src/config.js";
import { PROBE_PATHS } from "../src/logger.js";

type LogCapture = { lines: string[]; write(chunk: string): void };

type ParsedLog = {
  level?: number;
  msg?: string;
  req?: { url?: string; method?: string };
};

function createLogCapture(): LogCapture {
  const lines: string[] = [];
  return {
    lines,
    write(chunk: string) {
      lines.push(chunk);
    },
  };
}

function parseLogs(capture: LogCapture): ParsedLog[] {
  return capture.lines.map((line) => JSON.parse(line) as ParsedLog);
}

function requestLogLines(logs: ParsedLog[]): ParsedLog[] {
  return logs.filter((row) => row.msg === "incoming request" || row.msg === "request completed");
}

describe("probe request logging (STH-116)", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  describe("API server", () => {
    it("writes no request log line for /healthz or /readyz", async () => {
      const capture = createLogCapture();
      const config = loadConfig({
        NODE_ENV: "test",
        HOST: "127.0.0.1",
        PORT: "8080",
        LOG_LEVEL: "info",
      });
      app = await buildApp(config, {
        pool: null,
        loggerDestination: capture,
        auth: { config: null, skipDiscovery: true },
      });
      await app.ready();

      for (const path of PROBE_PATHS) {
        const before = capture.lines.length;
        const res = await app.inject({ method: "GET", url: path });
        expect(res.statusCode).toBe(200);
        expect(
          requestLogLines(parseLogs({ ...capture, lines: capture.lines.slice(before) })),
        ).toEqual([]);
      }
    });

    it("still writes request log lines for a normal request", async () => {
      const capture = createLogCapture();
      const config = loadConfig({
        NODE_ENV: "test",
        HOST: "127.0.0.1",
        PORT: "8080",
        LOG_LEVEL: "info",
      });
      app = await buildApp(config, {
        pool: null,
        loggerDestination: capture,
        auth: { config: null, skipDiscovery: true },
      });
      await app.ready();

      // Any non-probe route must still emit Fastify request lines (status may be
      // 401/503 depending on auth/DB wiring — we only care about logging).
      const res = await app.inject({ method: "GET", url: "/v1/devices" });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);

      const requestLines = requestLogLines(parseLogs(capture));
      expect(requestLines.length).toBeGreaterThanOrEqual(1);
      expect(requestLines.some((row) => row.msg === "incoming request")).toBe(true);
      expect(requestLines.some((row) => row.req?.url === "/v1/devices")).toBe(true);
    });

    it("logs a failing readiness probe at warn without request log lines", async () => {
      const capture = createLogCapture();
      const failingPool = {
        query: async () => {
          throw new Error("connection refused");
        },
      } as unknown as Pool;

      const config = loadConfig({
        NODE_ENV: "test",
        HOST: "127.0.0.1",
        PORT: "8080",
        LOG_LEVEL: "info",
      });
      app = await buildApp(config, {
        pool: failingPool,
        loggerDestination: capture,
        auth: { config: null, skipDiscovery: true },
      });
      await app.ready();

      const res = await app.inject({ method: "GET", url: "/readyz" });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({
        code: "service_unavailable",
        status: 503,
        instance: "/readyz",
      });

      const logs = parseLogs(capture);
      expect(requestLogLines(logs)).toEqual([]);

      const failure = logs.find((row) => row.msg === "readiness check failed");
      expect(failure).toBeDefined();
      expect(failure!.level).toBeGreaterThanOrEqual(40);
    });
  });

  describe("MCP server", () => {
    it("writes no request log line for /healthz or /readyz", async () => {
      const capture = createLogCapture();
      const config = loadMcpConfig({
        NODE_ENV: "test",
        LOG_LEVEL: "info",
        MCP_PUBLIC_URL: "http://127.0.0.1:8081",
        API_INTERNAL_URL: "http://127.0.0.1:8080",
      });
      app = await buildMcpApp(config, { loggerDestination: capture });
      await app.ready();

      for (const path of PROBE_PATHS) {
        const before = capture.lines.length;
        const res = await app.inject({ method: "GET", url: path });
        expect(res.statusCode).toBe(200);
        expect(
          requestLogLines(parseLogs({ ...capture, lines: capture.lines.slice(before) })),
        ).toEqual([]);
      }
    });

    it("still writes request log lines for a normal request", async () => {
      const capture = createLogCapture();
      const config = loadMcpConfig({
        NODE_ENV: "test",
        LOG_LEVEL: "info",
        MCP_PUBLIC_URL: "http://127.0.0.1:8081",
        API_INTERNAL_URL: "http://127.0.0.1:8080",
      });
      app = await buildMcpApp(config, { loggerDestination: capture });
      await app.ready();

      const res = await app.inject({ method: "GET", url: "/mcp" });
      expect(res.statusCode).toBe(405);

      const requestLines = requestLogLines(parseLogs(capture));
      expect(requestLines.length).toBeGreaterThanOrEqual(1);
      expect(requestLines.some((row) => row.msg === "incoming request")).toBe(true);
      expect(requestLines.some((row) => row.req?.url === "/mcp")).toBe(true);
    });

    it("logs a failing readiness probe at warn without request log lines", async () => {
      const capture = createLogCapture();
      const config = loadMcpConfig({
        NODE_ENV: "test",
        LOG_LEVEL: "info",
        MCP_PUBLIC_URL: "http://127.0.0.1:8081",
        API_INTERNAL_URL: "http://127.0.0.1:8080",
      });
      app = await buildMcpApp(config, {
        loggerDestination: capture,
        readyCheck: async () => {
          throw new Error("upstream unavailable");
        },
      });
      await app.ready();

      const res = await app.inject({ method: "GET", url: "/readyz" });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: "not_ready" });

      const logs = parseLogs(capture);
      expect(requestLogLines(logs)).toEqual([]);

      const failure = logs.find((row) => row.msg === "readiness check failed");
      expect(failure).toBeDefined();
      expect(failure!.level).toBeGreaterThanOrEqual(40);
      expect(capture.lines.join("")).not.toContain("smsg_pat_");
      expect(capture.lines.join("")).not.toContain("cf-access");
    });
  });
});
