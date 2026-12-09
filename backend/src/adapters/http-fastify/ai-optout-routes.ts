import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AiOptoutError, MAX_AI_OPTOUT_PATTERN_LEN } from "../../domain/ai/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import { requireOwnerWriteAuth } from "./auth-plugin.js";
import { sendProblem, type ProblemCode } from "./problems.js";

const createBodySchema = z
  .object({
    pattern: z.string().min(1).max(MAX_AI_OPTOUT_PATTERN_LEN),
  })
  .strict();

function clientIp(request: FastifyRequest): string | null {
  const ip = request.ip?.trim();
  if (!ip || !/^[0-9a-fA-F:.]+$/.test(ip)) {
    return null;
  }
  return ip;
}

function toDto(row: { id: string; pattern: string; normalized: string; createdAt: Date }) {
  return {
    id: row.id,
    pattern: row.pattern,
    normalized: row.normalized,
    created_at: row.createdAt.toISOString(),
  };
}

function mapAiOptoutError(
  reply: FastifyReply,
  request: FastifyRequest,
  err: unknown,
  instance: string,
  infraDetail: string,
): FastifyReply | void {
  if (err instanceof AiOptoutError) {
    return sendProblem(reply, err.code as ProblemCode, err.status, err.message, {
      instance,
      retryable: err.retryable,
      ...(err.errors ? { errors: err.errors } : {}),
    });
  }
  if (isInfrastructureError(err) || err instanceof InfrastructureError) {
    request.log.error(
      { err: err instanceof Error ? err.message : String(err) },
      "AI opt-out infra failed",
    );
    return sendProblem(reply, "service_unavailable", 503, infraDetail, {
      retryable: true,
      instance,
    });
  }
  throw err;
}

/**
 * Owner AI sender opt-out CRUD (STH-29).
 *
 * Session / OIDC JWT only (`requireOwnerWriteAuth`): owner PATs get `403`
 * like `/v1/tokens`. Shared-stream grantees have no access (owner RLS).
 * Duplicate normalised patterns → `409 conflict`. Cap → `400 ai_optout_limit`.
 */
export async function aiOptoutRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/ai-optouts", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const create = app.aiOptoutUseCases?.createAiOptout ?? null;
    if (!create) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/ai-optouts",
      });
    }

    const parsed = createBodySchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return sendProblem(reply, "invalid_request", 400, "Invalid request body", {
        instance: "/v1/ai-optouts",
        errors: [
          {
            path: issue?.path.join(".") || "pattern",
            message: issue?.message || "Invalid request body",
          },
        ],
      });
    }

    try {
      const row = await create.execute({
        ownerId: request.ownerId!,
        pattern: parsed.data.pattern,
        clientIp: clientIp(request),
      });
      return reply.status(201).send(toDto(row));
    } catch (err) {
      return mapAiOptoutError(reply, request, err, "/v1/ai-optouts", "Failed to create AI opt-out");
    }
  });

  app.get("/v1/ai-optouts", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const list = app.aiOptoutUseCases?.listAiOptouts ?? null;
    if (!list) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/ai-optouts",
      });
    }
    try {
      const rows = await list.execute({ ownerId: request.ownerId! });
      return reply.status(200).send({ optouts: rows.map(toDto) });
    } catch (err) {
      return mapAiOptoutError(reply, request, err, "/v1/ai-optouts", "Failed to list AI opt-outs");
    }
  });

  app.delete(
    "/v1/ai-optouts/:id",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const del = app.aiOptoutUseCases?.deleteAiOptout ?? null;
      if (!del) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/ai-optouts",
        });
      }
      const { id } = request.params as { id: string };
      try {
        await del.execute({
          ownerId: request.ownerId!,
          id,
          clientIp: clientIp(request),
        });
        return reply.status(204).send();
      } catch (err) {
        return mapAiOptoutError(
          reply,
          request,
          err,
          `/v1/ai-optouts/${id}`,
          "Failed to delete AI opt-out",
        );
      }
    },
  );
}
