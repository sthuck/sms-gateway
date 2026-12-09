import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import type {
  CreateAiOptout,
  DeleteAiOptout,
  ListAiOptouts,
} from "../../application/use-cases/index.js";

export type AiOptoutUseCases = {
  createAiOptout: CreateAiOptout | null;
  listAiOptouts: ListAiOptouts | null;
  deleteAiOptout: DeleteAiOptout | null;
};

declare module "fastify" {
  interface FastifyInstance {
    aiOptoutUseCases: AiOptoutUseCases | null;
  }
}

export type AiOptoutPluginOptions = {
  useCases?: AiOptoutUseCases | null | undefined;
};

async function aiOptoutPluginImpl(
  app: FastifyInstance,
  opts: AiOptoutPluginOptions,
): Promise<void> {
  app.decorate("aiOptoutUseCases", opts.useCases ?? null);
}

export const aiOptoutPlugin = fp(aiOptoutPluginImpl, {
  name: "ai-optout-plugin",
  fastify: "5.x",
});
