import {
  AiOptoutError,
  MAX_AI_OPTOUTS_PER_OWNER,
  parseAiOptoutPattern,
  type SenderAiOptout,
} from "../../domain/ai/index.js";
import type { FormatPhoneSender } from "../../domain/message/types.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { IdGenerator } from "../../ports/outbound/id-generator.js";
import type { SenderAiOptoutRepository } from "../../ports/outbound/sender-ai-optout-repository.js";

export type CreateAiOptoutInput = {
  ownerId: string;
  pattern: unknown;
  clientIp?: string | null;
  now?: Date;
};

export type CreateAiOptoutDeps = {
  optouts: SenderAiOptoutRepository;
  ids: IdGenerator;
  formatPhone: FormatPhoneSender;
  defaultRegion: string;
};

export class CreateAiOptout {
  constructor(private readonly deps: CreateAiOptoutDeps) {}

  async execute(input: CreateAiOptoutInput): Promise<SenderAiOptout> {
    const parsed = parseAiOptoutPattern(
      input.pattern,
      this.deps.defaultRegion,
      this.deps.formatPhone,
    );
    const now = input.now ?? new Date();
    const id = this.deps.ids.uuid();

    try {
      const result = await this.deps.optouts.insert({
        id,
        ownerId: input.ownerId,
        pattern: parsed.pattern,
        normalized: parsed.normalized,
        audit: {
          actorId: input.ownerId,
          ip: input.clientIp ?? null,
        },
      });

      if (result.outcome === "duplicate") {
        throw new AiOptoutError("conflict", 409, "Opt-out pattern already exists", {
          errors: [{ path: "pattern", message: "Opt-out pattern already exists" }],
        });
      }
      if (result.outcome === "limit_exceeded") {
        throw new AiOptoutError(
          "ai_optout_limit",
          400,
          `At most ${MAX_AI_OPTOUTS_PER_OWNER} AI opt-outs per owner`,
          {
            errors: [
              {
                path: "pattern",
                message: `At most ${MAX_AI_OPTOUTS_PER_OWNER} AI opt-outs per owner`,
              },
            ],
          },
        );
      }

      // Prefer DB timestamps when present; fall back to request `now`.
      return {
        ...result.optout,
        createdAt: result.optout.createdAt ?? now,
      };
    } catch (err) {
      if (err instanceof AiOptoutError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "create AI opt-out failed");
    }
  }
}
