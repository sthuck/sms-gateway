import type { RateLimitDecision } from "../../domain/device/types.js";

/**
 * Owner invite rate limit (20 / hour via `app.rate_limit_buckets`).
 * Infra failures MUST throw `InfrastructureError`.
 */
export type ShareInviteRateLimiter = {
  checkInviteAllowed(ownerId: string): Promise<RateLimitDecision>;
};
