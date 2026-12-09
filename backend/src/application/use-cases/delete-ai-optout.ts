import { AiOptoutError } from "../../domain/ai/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { SenderAiOptoutRepository } from "../../ports/outbound/sender-ai-optout-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type DeleteAiOptoutInput = {
  ownerId: string;
  id: string;
  clientIp?: string | null;
};

export type DeleteAiOptoutDeps = {
  optouts: SenderAiOptoutRepository;
};

export class DeleteAiOptout {
  constructor(private readonly deps: DeleteAiOptoutDeps) {}

  async execute(input: DeleteAiOptoutInput): Promise<void> {
    if (!UUID_RE.test(input.id)) {
      throw new AiOptoutError("not_found", 404, "Opt-out not found");
    }

    try {
      const result = await this.deps.optouts.delete(input.ownerId, input.id, {
        actorId: input.ownerId,
        ip: input.clientIp ?? null,
      });
      if (result === "missing") {
        throw new AiOptoutError("not_found", 404, "Opt-out not found");
      }
    } catch (err) {
      if (err instanceof AiOptoutError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "delete AI opt-out failed");
    }
  }
}
