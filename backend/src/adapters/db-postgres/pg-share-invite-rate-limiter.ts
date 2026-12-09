import type { Pool } from "pg";
import type { RateLimitDecision } from "../../domain/device/types.js";
import { SHARE_INVITE_WINDOW_SEC, SHARE_INVITES_PER_HOUR } from "../../domain/share/index.js";
import type { ShareInviteRateLimiter } from "../../ports/outbound/share-invite-rate-limiter.js";
import { consumeRateLimit } from "./rate-limit.js";

export class PgShareInviteRateLimiter implements ShareInviteRateLimiter {
  constructor(
    private readonly pool: Pool,
    private readonly limit = SHARE_INVITES_PER_HOUR,
    private readonly windowSec = SHARE_INVITE_WINDOW_SEC,
  ) {}

  checkInviteAllowed(ownerId: string): Promise<RateLimitDecision> {
    return consumeRateLimit(this.pool, `share_invite:${ownerId}`, this.limit, this.windowSec);
  }
}
