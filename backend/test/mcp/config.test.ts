import { describe, expect, it } from "vitest";
import {
  isCatchAllCidr,
  loadMcpConfig,
  MCP_MAX_TRUST_PROXY_HOPS,
  resolveMcpTrustProxy,
} from "../../src/adapters/mcp/config.js";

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
    expect(config.rateLimitPerIp).toBe(60);
    expect(config.rateLimitMaxBuckets).toBe(4_096);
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

  it("M1: production allows TRUST_PROXY hop count within the max", () => {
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

  it("M2: production refuses catch-all IPv4 CIDR 0.0.0.0/0", () => {
    expect(() =>
      loadMcpConfig({
        ...REQUIRED,
        NODE_ENV: "production",
        TRUST_PROXY: "0.0.0.0/0",
      }),
    ).toThrow(/catch-all CIDR/);
  });

  it("M2: production refuses catch-all IPv6 CIDR ::/0", () => {
    expect(() =>
      loadMcpConfig({
        ...REQUIRED,
        NODE_ENV: "production",
        MCP_TRUSTED_PROXIES: "::/0",
      }),
    ).toThrow(/catch-all CIDR/);
  });

  it("M2: production refuses hop counts above the max", () => {
    expect(() =>
      loadMcpConfig({
        ...REQUIRED,
        NODE_ENV: "production",
        TRUST_PROXY: String(MCP_MAX_TRUST_PROXY_HOPS + 1),
      }),
    ).toThrow(new RegExp(`exceeds max ${MCP_MAX_TRUST_PROXY_HOPS}`));
  });

  it("M2: unset NODE_ENV is treated as production for trust-proxy checks", () => {
    expect(() =>
      loadMcpConfig({
        ...REQUIRED,
        TRUST_PROXY: "true",
      }),
    ).toThrow(/refused in production/);
    const config = loadMcpConfig({
      ...REQUIRED,
      TRUST_PROXY: "1",
    });
    expect(config.NODE_ENV).toBe("production");
    expect(config.trustProxy).toBe(1);
  });

  it("parses rate-limit env overrides", () => {
    const config = loadMcpConfig({
      ...REQUIRED,
      NODE_ENV: "test",
      MCP_RATE_LIMIT_PER_TOKEN: "5",
      MCP_RATE_LIMIT_WINDOW_SEC: "30",
      MCP_RATE_LIMIT_PER_IP: "7",
      MCP_RATE_LIMIT_IP_WINDOW_SEC: "15",
      MCP_RATE_LIMIT_MAX_BUCKETS: "64",
    });
    expect(config.rateLimitPerToken).toBe(5);
    expect(config.rateLimitWindowSec).toBe(30);
    expect(config.rateLimitPerIp).toBe(7);
    expect(config.rateLimitIpWindowSec).toBe(15);
    expect(config.rateLimitMaxBuckets).toBe(64);
  });
});

describe("resolveMcpTrustProxy", () => {
  it("refuses boolean true only when enforcing production rules", () => {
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

  it.each([
    ["0.0.0.0/0", true],
    ["::/0", true],
    ["::0/0", true],
    ["0:0:0:0:0:0:0:0/0", true],
    ["10.0.0.0/0", true],
    ["0.0.0.0", true],
    ["::", true],
    ["10.0.0.0/8", false],
    ["173.245.48.0/20", false],
    ["2400:cb00::/32", false],
    ["127.0.0.1", false],
    ["::1", false],
  ] as const)("isCatchAllCidr(%j) → %s", (entry, expected) => {
    expect(isCatchAllCidr(entry)).toBe(expected);
  });

  it("isCatchAllCidr throws a clear error for invalid entries", () => {
    expect(() => isCatchAllCidr("not-a-cidr")).toThrow(/invalid IP\/CIDR/i);
    expect(() => isCatchAllCidr("10.0.0.0/33")).toThrow(/invalid IP\/CIDR/i);
    expect(() => isCatchAllCidr("")).toThrow(/empty/i);
  });

  it("production refuse catch-all forms beyond exact 0.0.0.0/0 and ::/0", () => {
    for (const entry of ["::0/0", "0:0:0:0:0:0:0:0/0", "10.0.0.0/0", "0.0.0.0", "::"]) {
      expect(() =>
        resolveMcpTrustProxy({
          nodeEnv: "production",
          trustProxyRaw: entry,
          trustedProxiesRaw: "",
        }),
      ).toThrow(/catch-all|not a valid IP\/CIDR/i);
    }
  });

  it("production accepts Cloudflare-style ranges and private nets", () => {
    expect(
      resolveMcpTrustProxy({
        nodeEnv: "production",
        trustProxyRaw: "173.245.48.0/20,2400:cb00::/32,10.0.0.0/8",
        trustedProxiesRaw: "",
      }),
    ).toEqual(["173.245.48.0/20", "2400:cb00::/32", "10.0.0.0/8"]);
  });
});
