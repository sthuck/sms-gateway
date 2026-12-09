import type { RateLimitDecision } from "../../domain/device/types.js";

/**
 * Per-viewer shared-stream page rate limit (120 / min via `app.rate_limit_buckets`).
 * Infra failures MUST throw `InfrastructureError`.
 */
export type ShareReadRateLimiter = {
  checkReadAllowed(viewerId: string): Promise<RateLimitDecision>;
};
