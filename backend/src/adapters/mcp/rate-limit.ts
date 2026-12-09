/**
 * In-memory fixed-window rate limiter for the MCP process.
 *
 * Mirrors the decision shape and windowing rules of
 * `adapters/db-postgres/rate-limit.ts` `consumeRateLimit` (limit, remaining,
 * resetSec, retryAfterSec) without touching Postgres — MCP has no DATABASE_URL
 * (`mcp-no-db`). Safe for the chart's default `replicaCount: 1`; multi-replica
 * MCP would under-enforce until a shared store exists.
 */

import { createHash } from "node:crypto";
import type { RateLimitDecision } from "../../domain/device/types.js";

export type { RateLimitDecision };

export const DEFAULT_MCP_RATE_LIMIT_PER_TOKEN = 120;
export const DEFAULT_MCP_RATE_LIMIT_WINDOW_SEC = 60;

type Bucket = {
  windowStartMs: number;
  hitCount: number;
};

export type McpRateLimiter = {
  /**
   * Consume `n` hits against `bucketKey` in a fixed window.
   * Never logs or stores the raw key material beyond the opaque bucket string.
   */
  consume(bucketKey: string, limit: number, windowSec: number, n?: number): RateLimitDecision;
};

export function hashMcpTokenForRateLimit(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Bucket key for a PAT. Pass the raw token (not the Authorization header). */
export function mcpPatRateLimitBucketKey(token: string): string {
  return `mcp:pat:${hashMcpTokenForRateLimit(token)}`;
}

export function createInMemoryFixedWindowRateLimiter(options?: {
  /** Test clock (epoch ms). */
  now?: () => number;
}): McpRateLimiter {
  const buckets = new Map<string, Bucket>();
  const nowFn = options?.now ?? Date.now;

  return {
    consume(bucketKey: string, limit: number, windowSec: number, n = 1): RateLimitDecision {
      if (n < 1) {
        throw new Error("rate limit consume n must be >= 1");
      }
      const nowMs = nowFn();
      const windowMs = windowSec * 1000;
      let bucket = buckets.get(bucketKey);
      if (!bucket || nowMs - bucket.windowStartMs >= windowMs) {
        bucket = { windowStartMs: nowMs, hitCount: 0 };
        buckets.set(bucketKey, bucket);
      }

      const resetSec = Math.max(1, Math.ceil((windowMs - (nowMs - bucket.windowStartMs)) / 1000));

      if (bucket.hitCount + n > limit) {
        return {
          allowed: false,
          limit,
          remaining: Math.max(0, limit - bucket.hitCount),
          resetSec,
          retryAfterSec: resetSec,
        };
      }

      bucket.hitCount += n;
      return {
        allowed: true,
        limit,
        remaining: Math.max(0, limit - bucket.hitCount),
        resetSec,
        retryAfterSec: 0,
      };
    },
  };
}

export function rateLimitHeaders(decision: RateLimitDecision): Record<string, number> {
  return {
    "RateLimit-Limit": decision.limit,
    "RateLimit-Remaining": decision.remaining,
    "RateLimit-Reset": decision.resetSec,
  };
}
