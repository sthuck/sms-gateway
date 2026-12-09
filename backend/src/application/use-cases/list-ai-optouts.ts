import type { SenderAiOptout } from "../../domain/ai/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { SenderAiOptoutRepository } from "../../ports/outbound/sender-ai-optout-repository.js";

export type ListAiOptoutsDeps = {
  optouts: SenderAiOptoutRepository;
};

export class ListAiOptouts {
  constructor(private readonly deps: ListAiOptoutsDeps) {}

  async execute(input: { ownerId: string }): Promise<SenderAiOptout[]> {
    try {
      return await this.deps.optouts.list(input.ownerId);
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "list AI opt-outs failed");
    }
  }
}
