import { ShareError } from "../../domain/share/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { AuditRepository } from "../../ports/outbound/audit-repository.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RevokeStreamShareInput = {
  ownerId: string;
  streamId: string;
  shareId: string;
  clientIp?: string | null;
};

export type RevokeStreamShareDeps = {
  shares: ShareRepository;
  audit: AuditRepository;
};

export class RevokeStreamShare {
  constructor(private readonly deps: RevokeStreamShareDeps) {}

  async execute(input: RevokeStreamShareInput): Promise<void> {
    if (!UUID_RE.test(input.streamId) || !UUID_RE.test(input.shareId)) {
      throw new ShareError("not_found", 404, "Share not found");
    }

    try {
      const outcome = await this.deps.shares.revoke(input.ownerId, input.streamId, input.shareId);
      if (outcome === "missing") {
        throw new ShareError("not_found", 404, "Share not found");
      }
      if (outcome === "revoked") {
        await this.deps.audit.append({
          ownerId: input.ownerId,
          actorType: "owner_session",
          actorId: input.ownerId,
          action: "share.revoke",
          streamId: input.streamId,
          targetType: "stream_share",
          targetId: input.shareId,
          ip: input.clientIp ?? null,
        });
      }
    } catch (err) {
      if (err instanceof ShareError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "revoke stream share failed");
    }
  }
}
