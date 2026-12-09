import type { Pool } from "pg";
import type { RateLimitDecision } from "../../domain/device/types.js";
import { SHARE_READ_WINDOW_SEC, SHARE_READS_PER_MINUTE } from "../../domain/share/index.js";
import type { ShareReadRateLimiter } from "../../ports/outbound/share-read-rate-limiter.js";
import { consumeRateLimit } from "./rate-limit.js";

export class PgShareReadRateLimiter implements ShareReadRateLimiter {
  constructor(
    private readonly pool: Pool,
    private readonly limit = SHARE_READS_PER_MINUTE,
    private readonly windowSec = SHARE_READ_WINDOW_SEC,
  ) {}

  checkReadAllowed(viewerId: string): Promise<RateLimitDecision> {
    return consumeRateLimit(this.pool, `share_read:${viewerId}`, this.limit, this.windowSec);
  }
}
