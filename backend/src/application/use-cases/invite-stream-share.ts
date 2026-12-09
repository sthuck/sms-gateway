import {
  buildUniformInviteBody,
  normalizeInviteEmail,
  SHARE_INVITE_TTL_MS,
  ShareError,
  type UniformInviteBody,
} from "../../domain/share/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ShareInviteRateLimiter } from "../../ports/outbound/share-invite-rate-limiter.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";
import type { UserRepository } from "../../ports/outbound/user-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type InviteStreamShareInput = {
  ownerId: string;
  streamId: string;
  email: unknown;
  clientIp?: string | null;
  /** Injected for tests; defaults to Date.now(). */
  now?: Date;
};

export type InviteStreamShareDeps = {
  shares: ShareRepository;
  users: UserRepository;
  rateLimiter: ShareInviteRateLimiter;
};

export class InviteStreamShare {
  constructor(private readonly deps: InviteStreamShareDeps) {}

  async execute(input: InviteStreamShareInput): Promise<UniformInviteBody> {
    if (!UUID_RE.test(input.streamId)) {
      throw new ShareError("not_found", 404, "Stream not found");
    }

    let inviteeEmail: string;
    try {
      inviteeEmail = normalizeInviteEmail(input.email);
    } catch {
      throw new ShareError("invalid_request", 400, "Invalid invite email", {
        errors: [{ path: "email", message: "Invalid invite email" }],
      });
    }

    const now = input.now ?? new Date();
    const expiresAt = new Date(now.getTime() + SHARE_INVITE_TTL_MS);
    const uniform = buildUniformInviteBody({
      streamId: input.streamId,
      inviteeEmail,
      now,
      expiresAt,
    });

    try {
      const rate = await this.deps.rateLimiter.checkInviteAllowed(input.ownerId);
      if (!rate.allowed) {
        throw new ShareError("invite_rate_limited", 429, "Invite rate limit exceeded", {
          retryable: true,
          retryAfterSec: rate.retryAfterSec,
        });
      }

      const owner = await this.deps.users.findById(input.ownerId, input.ownerId);
      if (!owner) {
        throw new ShareError("not_found", 404, "Stream not found");
      }
      if (owner.email.trim().toLowerCase() === inviteeEmail) {
        throw new ShareError("invalid_request", 400, "Cannot share a stream with yourself", {
          errors: [{ path: "email", message: "Cannot share a stream with yourself" }],
        });
      }

      const existingAccount = await this.deps.users.findByEmail(inviteeEmail);
      const granteeId =
        existingAccount && existingAccount.ownerId !== input.ownerId
          ? existingAccount.ownerId
          : null;

      const result = await this.deps.shares.insert({
        ownerId: input.ownerId,
        streamId: input.streamId,
        inviteeEmail,
        granteeId,
        expiresAt,
        inviteAudit: {
          actorId: input.ownerId,
          ip: input.clientIp ?? null,
        },
      });

      if (result === null) {
        throw new ShareError("not_found", 404, "Stream not found");
      }
      if (result.outcome === "limit_exceeded") {
        if (result.limit === "per_stream") {
          throw new ShareError(
            "share_limit_per_stream",
            429,
            "Share limit for this stream exceeded",
            { retryable: true },
          );
        }
        throw new ShareError("share_limit_pending_owner", 429, "Pending invite limit exceeded", {
          retryable: true,
        });
      }

      // Always request-derived — never echo stored id/status/email (STH-84).
      return uniform;
    } catch (err) {
      if (err instanceof ShareError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "invite stream share failed");
    }
  }
}
