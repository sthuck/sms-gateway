import { describe, expect, it } from "vitest";
import {
  createInMemoryFixedWindowRateLimiter,
  mcpIpRateLimitBucketKey,
  mcpPatRateLimitBucketKey,
} from "../../src/adapters/mcp/rate-limit.js";

describe("MCP in-memory rate limiter (STH-108)", () => {
  it("keeps map size at or under the hard cap with many distinct keys (LRU)", () => {
    const limiter = createInMemoryFixedWindowRateLimiter({ maxBuckets: 8 });
    for (let i = 0; i < 40; i += 1) {
      limiter.consume(`mcp:pat:key-${i}`, 100, 60);
    }
    expect(limiter.size()).toBeLessThanOrEqual(8);
    expect(limiter.size()).toBe(8);
  });

  it("lazily sweeps expired windows so size drops after the window elapses", () => {
    let now = 1_000;
    const limiter = createInMemoryFixedWindowRateLimiter({
      maxBuckets: 100,
      now: () => now,
    });
    for (let i = 0; i < 10; i += 1) {
      limiter.consume(`mcp:pat:exp-${i}`, 10, 1);
    }
    expect(limiter.size()).toBe(10);
    now += 2_000;
    // Next consume triggers a sweep path and replaces the touched key.
    limiter.consume("mcp:pat:exp-0", 10, 1);
    expect(limiter.size()).toBeLessThanOrEqual(2);
  });

  it("denies when the fixed window is exhausted and returns Retry-After semantics", () => {
    const limiter = createInMemoryFixedWindowRateLimiter({ maxBuckets: 16 });
    const key = mcpPatRateLimitBucketKey("smsg_pat_550e8400-e29b-41d4-a716-446655440000_x");
    expect(limiter.consume(key, 2, 60).allowed).toBe(true);
    expect(limiter.consume(key, 2, 60).allowed).toBe(true);
    const denied = limiter.consume(key, 2, 60);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSec).toBeGreaterThan(0);
    expect(denied.remaining).toBe(0);
  });

  it("uses distinct bucket namespaces for IP vs PAT keys", () => {
    expect(mcpIpRateLimitBucketKey("203.0.113.9")).toBe("mcp:ip:203.0.113.9");
    expect(mcpPatRateLimitBucketKey("tok")).toMatch(/^mcp:pat:[0-9a-f]{64}$/);
    expect(mcpPatRateLimitBucketKey("tok")).not.toContain("tok");
  });
});
