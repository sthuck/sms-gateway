import type { IncomingShare } from "../../domain/share/types.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ShareRepository } from "../../ports/outbound/share-repository.js";

export type ListIncomingSharesInput = {
  viewerId: string;
};

export type ListIncomingSharesDeps = {
  shares: ShareRepository;
};

export class ListIncomingShares {
  constructor(private readonly deps: ListIncomingSharesDeps) {}

  async execute(input: ListIncomingSharesInput): Promise<IncomingShare[]> {
    try {
      return await this.deps.shares.listIncoming({ viewerId: input.viewerId });
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "list incoming shares failed");
    }
  }
}
