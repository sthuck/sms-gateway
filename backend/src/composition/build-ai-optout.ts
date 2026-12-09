import type { Pool } from "pg";
import {
  CreateAiOptout,
  DeleteAiOptout,
  ListAiOptouts,
  PrepareForClassifier,
} from "../application/use-cases/index.js";
import type { AiOptoutUseCases } from "../adapters/http-fastify/ai-optout-plugin.js";
import { PgSenderAiOptoutRepository } from "../adapters/db-postgres/sender-ai-optout-repository.js";
import { formatPhoneSender } from "../adapters/phone/index.js";
import { systemIdGenerator } from "../adapters/auth-oidc/index.js";
import type { FormatPhoneSender } from "../domain/message/types.js";

export type BuildAiOptoutStackOptions = {
  pool: Pool | null;
  /** Default region for E.164 normalisation (ingest default). */
  defaultRegion?: string;
  formatPhone?: FormatPhoneSender;
};

export type AiOptoutStack = {
  useCases: AiOptoutUseCases | null;
  prepareForClassifier: PrepareForClassifier | null;
};

export function buildAiOptoutStack(options: BuildAiOptoutStackOptions): AiOptoutStack {
  if (!options.pool) {
    return { useCases: null, prepareForClassifier: null };
  }
  const optouts = new PgSenderAiOptoutRepository(options.pool);
  const formatPhone = options.formatPhone ?? formatPhoneSender;
  const defaultRegion = options.defaultRegion ?? "US";
  const ids = systemIdGenerator;

  return {
    useCases: {
      createAiOptout: new CreateAiOptout({ optouts, ids, formatPhone, defaultRegion }),
      listAiOptouts: new ListAiOptouts({ optouts }),
      deleteAiOptout: new DeleteAiOptout({ optouts }),
    },
    prepareForClassifier: new PrepareForClassifier({ optouts, formatPhone, defaultRegion }),
  };
}
