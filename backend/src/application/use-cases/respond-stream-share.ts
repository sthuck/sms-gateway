import { ShareError } from "../../domain/share/index.js";
import type { IncomingShare } from "../../domain/share/types.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { AuditRepository } from "../../ports/outbound/audit-repository.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";
import type { UserRepository } from "../../ports/outbound/user-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RespondStreamShareInput = {
  viewerId: string;
  shareId: string;
  accept: boolean;
  clientIp?: string | null;
};

export type RespondStreamShareDeps = {
  shares: ShareRepository;
  users: UserRepository;
  audit: AuditRepository;
};

/**
 * Accept or decline a pending invite claimed by the viewer (STH-71).
 * Expired, foreign, already-answered, and unknown ids → uniform ShareError 404.
 */
export class RespondStreamShare {
  constructor(private readonly deps: RespondStreamShareDeps) {}

  async execute(input: RespondStreamShareInput): Promise<IncomingShare> {
    if (!UUID_RE.test(input.shareId)) {
      throw new ShareError("not_found", 404, "Share not found");
    }

    try {
      const incoming = await this.deps.shares.listIncoming({ viewerId: input.viewerId });
      const before = incoming.find((row) => row.shareId === input.shareId);
      // Expired pending rows appear in the list with status `expired` but cannot
      // be answered — same 404 as foreign / unknown.
      if (!before || before.status !== "pending") {
        throw new ShareError("not_found", 404, "Share not found");
      }

      const result = await this.deps.shares.respond({
        viewerId: input.viewerId,
        shareId: input.shareId,
        accept: input.accept,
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
          action: input.accept ? "share.accept" : "share.decline",
          streamId: result.streamId,
          ip: input.clientIp ?? null,
        });
      }

      return {
        shareId: before.shareId,
        streamId: before.streamId,
        streamName: before.streamName,
        status: result.status,
        invitedAt: before.invitedAt,
        expiresAt: before.expiresAt,
        acceptedAt: result.acceptedAt,
        ownerDisplayName: before.ownerDisplayName,
        ownerEmail: before.ownerEmail,
      };
    } catch (err) {
      if (err instanceof ShareError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "respond stream share failed");
    }
  }
}
