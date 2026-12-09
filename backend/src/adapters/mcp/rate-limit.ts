/**
 * Bounded in-memory fixed-window rate limiters for the MCP process (STH-108).
 *
 * Mirrors the decision shape of `adapters/db-postgres/rate-limit.ts`
 * `consumeRateLimit` without Postgres (`mcp-no-db`).
 *
 * - Per-token buckets are created only after a successful PAT probe (see app.ts).
 * - Pre-auth / failed-probe traffic uses a separate per-IP limiter.
 * - Every map is hard-capped (LRU eviction) and lazily sweeps expired windows.
 */

import { createHash } from "node:crypto";
import type { RateLimitDecision } from "../../domain/device/types.js";

export type { RateLimitDecision };

export const DEFAULT_MCP_RATE_LIMIT_PER_TOKEN = 120;
export const DEFAULT_MCP_RATE_LIMIT_WINDOW_SEC = 60;
/** Pre-auth / failed-probe attempts per client IP. */
export const DEFAULT_MCP_RATE_LIMIT_PER_IP = 60;
export const DEFAULT_MCP_RATE_LIMIT_IP_WINDOW_SEC = 60;
/** Hard cap on distinct buckets per limiter map (LRU eviction when full). */
export const DEFAULT_MCP_RATE_LIMIT_MAX_BUCKETS = 4_096;

type Bucket = {
  windowStartMs: number;
  hitCount: number;
  /** Window length used when this bucket was last touched (for expiry sweep). */
  windowMs: number;
};

export type McpRateLimiter = {
  /**
   * Consume `n` hits against `bucketKey` in a fixed window.
   * Never logs or stores the raw key material beyond the opaque bucket string.
   */
  consume(bucketKey: string, limit: number, windowSec: number, n?: number): RateLimitDecision;
  /** Current number of live buckets (tests / diagnostics). */
  size(): number;
};

export function hashMcpTokenForRateLimit(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Bucket key for a PAT. Pass the raw token (not the Authorization header). */
export function mcpPatRateLimitBucketKey(token: string): string {
  return `mcp:pat:${hashMcpTokenForRateLimit(token)}`;
}

/** Bucket key for a client IP (pre-auth / failed probe). */
export function mcpIpRateLimitBucketKey(ip: string): string {
  return `mcp:ip:${ip}`;
}

export function createInMemoryFixedWindowRateLimiter(options?: {
  /** Test clock (epoch ms). */
  now?: () => number;
  /** Max distinct buckets retained (LRU). */
  maxBuckets?: number;
}): McpRateLimiter {
  const buckets = new Map<string, Bucket>();
  const nowFn = options?.now ?? Date.now;
  const maxBuckets = options?.maxBuckets ?? DEFAULT_MCP_RATE_LIMIT_MAX_BUCKETS;

  function sweepExpired(nowMs: number): void {
    for (const [key, bucket] of buckets) {
      if (nowMs - bucket.windowStartMs >= bucket.windowMs) {
        buckets.delete(key);
      }
    }
  }

  function touchLru(key: string, bucket: Bucket): void {
    // Map iteration order is insertion order; delete+set moves to the end (MRU).
    buckets.delete(key);
    buckets.set(key, bucket);
  }

  function evictOldestUntilRoom(): void {
    while (buckets.size >= maxBuckets) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  return {
    size(): number {
      return buckets.size;
    },

    consume(bucketKey: string, limit: number, windowSec: number, n = 1): RateLimitDecision {
      if (n < 1) {
        throw new Error("rate limit consume n must be >= 1");
      }
      const nowMs = nowFn();
      const windowMs = windowSec * 1000;

      // Lazy sweep of expired windows (map is hard-capped; O(size) is fine).
      sweepExpired(nowMs);

      let bucket = buckets.get(bucketKey);
      if (!bucket || nowMs - bucket.windowStartMs >= windowMs) {
        if (!bucket) {
          evictOldestUntilRoom();
        }
        bucket = { windowStartMs: nowMs, hitCount: 0, windowMs };
        buckets.set(bucketKey, bucket);
      } else {
        touchLru(bucketKey, bucket);
        bucket.windowMs = windowMs;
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
