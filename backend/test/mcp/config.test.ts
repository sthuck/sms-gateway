import { describe, expect, it } from "vitest";
import { loadMcpConfig, resolveMcpTrustProxy } from "../../src/adapters/mcp/config.js";

const REQUIRED = {
  MCP_PUBLIC_URL: "https://mcp.example.com",
  API_INTERNAL_URL: "http://api.sms-gateway.svc:8080",
};

describe("loadMcpConfig", () => {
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
    expect(config.rateLimitPerToken).toBe(120);
    expect(config.rateLimitWindowSec).toBe(60);
    expect(config.trustProxy).toBe(false);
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

  it("M1: production refuses TRUST_PROXY=true without an explicit trusted-proxy setting", () => {
    expect(() =>
      loadMcpConfig({
        ...REQUIRED,
        NODE_ENV: "production",
        TRUST_PROXY: "true",
      }),
    ).toThrow(/TRUST_PROXY=true is refused in production/);
  });

  it("M1: production allows TRUST_PROXY hop count", () => {
    const config = loadMcpConfig({
      ...REQUIRED,
      NODE_ENV: "production",
      TRUST_PROXY: "1",
    });
    expect(config.trustProxy).toBe(1);
  });

  it("M1: production allows MCP_TRUSTED_PROXIES CIDR list (wins over TRUST_PROXY=true)", () => {
    const config = loadMcpConfig({
      ...REQUIRED,
      NODE_ENV: "production",
      TRUST_PROXY: "true",
      MCP_TRUSTED_PROXIES: "10.0.0.0/8,172.16.0.0/12",
    });
    expect(config.trustProxy).toEqual(["10.0.0.0/8", "172.16.0.0/12"]);
  });

  it("M1: TRUST_PROXY=false keeps the socket peer (boolean false)", () => {
    const config = loadMcpConfig({
      ...REQUIRED,
      NODE_ENV: "production",
      TRUST_PROXY: "false",
    });
    expect(config.trustProxy).toBe(false);
  });

  it("parses rate-limit env overrides", () => {
    const config = loadMcpConfig({
      ...REQUIRED,
      NODE_ENV: "test",
      MCP_RATE_LIMIT_PER_TOKEN: "5",
      MCP_RATE_LIMIT_WINDOW_SEC: "30",
    });
    expect(config.rateLimitPerToken).toBe(5);
    expect(config.rateLimitWindowSec).toBe(30);
  });
});

describe("resolveMcpTrustProxy", () => {
  it("refuses boolean true only in production", () => {
    expect(() =>
      resolveMcpTrustProxy({
        nodeEnv: "production",
        trustProxyRaw: "true",
        trustedProxiesRaw: "",
      }),
    ).toThrow(/refused in production/);
    expect(
      resolveMcpTrustProxy({
        nodeEnv: "development",
        trustProxyRaw: "true",
        trustedProxiesRaw: "",
      }),
    ).toBe(true);
  });
});
