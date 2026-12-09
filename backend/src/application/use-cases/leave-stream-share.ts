import { ShareError } from "../../domain/share/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type LeaveStreamShareInput = {
  viewerId: string;
  shareId: string;
  clientIp?: string | null;
};

export type LeaveStreamShareDeps = {
  shares: ShareRepository;
};

/**
 * Grantee leaves an active share (STH-71 / STH-101).
 * Audit is written inside `app.share_leave` against the share's owner_id.
 * Already ended, pending, foreign, and unknown ids → uniform ShareError 404.
 */
export class LeaveStreamShare {
  constructor(private readonly deps: LeaveStreamShareDeps) {}

  async execute(input: LeaveStreamShareInput): Promise<void> {
    if (!UUID_RE.test(input.shareId)) {
      throw new ShareError("not_found", 404, "Share not found");
    }

    try {
      const result = await this.deps.shares.leave({
        viewerId: input.viewerId,
        shareId: input.shareId,
        ip: input.clientIp ?? null,
      });
      if (!result) {
        throw new ShareError("not_found", 404, "Share not found");
      }
    } catch (err) {
      if (err instanceof ShareError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "leave stream share failed");
    }
  }
}
