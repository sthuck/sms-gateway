import { afterEach, describe, expect, it } from "vitest";
import { loadMcpConfig } from "../../src/adapters/mcp/config.js";

const REQUIRED = {
  MCP_PUBLIC_URL: "https://mcp.example.com",
  API_INTERNAL_URL: "http://api.sms-gateway.svc:8080",
};

describe("loadMcpConfig", () => {
  afterEach(() => {
    // no process.env mutation in these tests
  });

  it("loads required URLs and defaults without DATABASE_URL", () => {
    const config = loadMcpConfig({
      ...REQUIRED,
      NODE_ENV: "test",
    });
    expect(config.mcpPublicUrl).toBe("https://mcp.example.com");
    expect(config.apiInternalUrl).toBe("http://api.sms-gateway.svc:8080");
    expect(config.PORT).toBe(8081);
    expect(config.allowedOrigins).toEqual([]);
    expect(config.bodyLimitBytes).toBe(1_048_576);
    expect(config.upstreamTimeoutMs).toBe(5_000);
  });

  it("parses MCP_ALLOWED_ORIGINS and strips trailing slashes on URLs", () => {
    const config = loadMcpConfig({
      MCP_PUBLIC_URL: "https://mcp.example.com/",
      API_INTERNAL_URL: "http://api:8080/",
      MCP_ALLOWED_ORIGINS: "https://app.example.com, https://other.example.com",
      NODE_ENV: "test",
    });
    expect(config.mcpPublicUrl).toBe("https://mcp.example.com");
    expect(config.apiInternalUrl).toBe("http://api:8080");
    expect(config.allowedOrigins).toEqual(["https://app.example.com", "https://other.example.com"]);
  });

  it("rejects missing MCP_PUBLIC_URL", () => {
    expect(() =>
      loadMcpConfig({
        API_INTERNAL_URL: "http://api:8080",
        NODE_ENV: "test",
      }),
    ).toThrow(/Invalid MCP configuration/);
  });

  it("rejects non-http URLs", () => {
    expect(() =>
      loadMcpConfig({
        MCP_PUBLIC_URL: "ftp://mcp.example.com",
        API_INTERNAL_URL: "http://api:8080",
        NODE_ENV: "test",
      }),
    ).toThrow(/Invalid MCP configuration/);
  });
});
