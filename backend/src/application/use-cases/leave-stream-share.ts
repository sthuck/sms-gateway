import { ShareError } from "../../domain/share/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { AuditRepository } from "../../ports/outbound/audit-repository.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";
import type { UserRepository } from "../../ports/outbound/user-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type LeaveStreamShareInput = {
  viewerId: string;
  shareId: string;
  clientIp?: string | null;
};

export type LeaveStreamShareDeps = {
  shares: ShareRepository;
  users: UserRepository;
  audit: AuditRepository;
};

/**
 * Grantee leaves an active share (STH-71).
 * Already ended, foreign, pending, and unknown ids → uniform ShareError 404.
 */
export class LeaveStreamShare {
  constructor(private readonly deps: LeaveStreamShareDeps) {}

  async execute(input: LeaveStreamShareInput): Promise<void> {
    if (!UUID_RE.test(input.shareId)) {
      throw new ShareError("not_found", 404, "Share not found");
    }

    try {
      const incoming = await this.deps.shares.listIncoming({ viewerId: input.viewerId });
      const before = incoming.find((row) => row.shareId === input.shareId);
      if (!before || before.status !== "active") {
        throw new ShareError("not_found", 404, "Share not found");
      }

      const result = await this.deps.shares.leave({
        viewerId: input.viewerId,
        shareId: input.shareId,
      });
      if (!result) {
        throw new ShareError("not_found", 404, "Share not found");
      }

      const owner = await this.deps.users.findByEmail(before.ownerEmail);
      if (owner) {
        await this.deps.audit.append({
          ownerId: owner.ownerId,
          actorType: "user",
          actorId: input.viewerId,
          action: "share.leave",
          streamId: result.streamId,
          ip: input.clientIp ?? null,
        });
      }
    } catch (err) {
      if (err instanceof ShareError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "leave stream share failed");
    }
  }
}
