import { ShareError } from "../../domain/share/index.js";
import type { StreamShare } from "../../domain/share/types.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ListStreamSharesInput = {
  ownerId: string;
  streamId: string;
};

export type ListStreamSharesDeps = {
  shares: ShareRepository;
};

export class ListStreamShares {
  constructor(private readonly deps: ListStreamSharesDeps) {}

  async execute(input: ListStreamSharesInput): Promise<StreamShare[]> {
    if (!UUID_RE.test(input.streamId)) {
      throw new ShareError("not_found", 404, "Stream not found");
    }

    try {
      const rows = await this.deps.shares.listByStream(input.ownerId, input.streamId);
      if (rows === null) {
        throw new ShareError("not_found", 404, "Stream not found");
      }
      return rows;
    } catch (err) {
      if (err instanceof ShareError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "list stream shares failed");
    }
  }
}
