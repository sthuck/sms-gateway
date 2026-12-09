import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AUDIT_EXPORT_MAX_ROWS, AuditError } from "../../domain/audit/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import { requireOwnerWriteAuth } from "./auth-plugin.js";
import { sendInvalidQuery, singleQueryString } from "./query-params.js";
import { sendProblem, type ProblemCode } from "./problems.js";

const listAuditQuerySchema = z
  .object({
    limit: singleQueryString.optional(),
    cursor: singleQueryString.optional(),
    action: z.union([singleQueryString, z.array(singleQueryString)]).optional(),
    actor_type: z.union([singleQueryString, z.array(singleQueryString)]).optional(),
    stream_id: z.union([singleQueryString, z.array(singleQueryString)]).optional(),
    from: singleQueryString.optional(),
    to: singleQueryString.optional(),
  })
  .passthrough();

const exportAuditQuerySchema = z
  .object({
    format: singleQueryString.optional(),
    action: z.union([singleQueryString, z.array(singleQueryString)]).optional(),
    actor_type: z.union([singleQueryString, z.array(singleQueryString)]).optional(),
    stream_id: z.union([singleQueryString, z.array(singleQueryString)]).optional(),
    from: singleQueryString.optional(),
    to: singleQueryString.optional(),
  })
  .passthrough();

function mapAuditError(
  reply: FastifyReply,
  request: FastifyRequest,
  err: unknown,
  instance: string,
  infraDetail: string,
): FastifyReply | void {
  if (err instanceof AuditError) {
    return sendProblem(reply, err.code as ProblemCode, err.status, err.message, {
      instance,
      retryable: err.retryable,
      ...(err.errors ? { errors: err.errors } : {}),
    });
  }
  if (isInfrastructureError(err) || err instanceof InfrastructureError) {
    request.log.error(
      { err: err instanceof Error ? err.message : String(err) },
      "audit infra failed",
    );
    return sendProblem(reply, "service_unavailable", 503, infraDetail, {
      retryable: true,
      instance,
    });
  }
  throw err;
}

function toEntryDto(entry: {
  id: string;
  occurredAt: Date;
  actorType: string;
  actorId: string;
  action: string;
  streamId: string | null;
  messageCount: number | null;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
}) {
  return {
    id: entry.id,
    occurred_at: entry.occurredAt.toISOString(),
    actor_type: entry.actorType,
    actor_id: entry.actorId,
    action: entry.action,
    stream_id: entry.streamId,
    message_count: entry.messageCount,
    target_type: entry.targetType,
    target_id: entry.targetId,
    ip: entry.ip,
    user_agent: entry.userAgent,
    metadata: entry.metadata,
  };
}

/**
 * Owner audit list + export (STH-30).
 *
 * Session / OIDC JWT only (`requireOwnerWriteAuth`): owner PATs get `403`
 * like `/v1/tokens`. Bad input → 400 with field errors; never 5xx.
 */
export async function auditRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/audit", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const list = app.auditUseCases?.listAuditEntries ?? null;
    if (!list) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/audit",
      });
    }

    const parsedQuery = listAuditQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return sendInvalidQuery(reply, "/v1/audit", parsedQuery);
    }
    const query = parsedQuery.data;

    try {
      const result = await list.execute({
        ownerId: request.ownerId!,
        ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        ...(query.action !== undefined ? { action: query.action } : {}),
        ...(query.actor_type !== undefined ? { actorType: query.actor_type } : {}),
        ...(query.stream_id !== undefined ? { streamId: query.stream_id } : {}),
        ...(query.from !== undefined ? { from: query.from } : {}),
        ...(query.to !== undefined ? { to: query.to } : {}),
      });
      return reply.status(200).send({
        entries: result.entries.map(toEntryDto),
        next_cursor: result.nextCursor,
      });
    } catch (err) {
      return mapAuditError(reply, request, err, "/v1/audit", "Failed to list audit entries");
    }
  });

  app.get("/v1/audit/export", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const exportUc = app.auditUseCases?.exportAuditEntries ?? null;
    if (!exportUc) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/audit/export",
      });
    }

    const parsedQuery = exportAuditQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return sendInvalidQuery(reply, "/v1/audit/export", parsedQuery);
    }
    const query = parsedQuery.data;

    try {
      const result = await exportUc.execute({
        ownerId: request.ownerId!,
        ...(query.format !== undefined ? { format: query.format } : {}),
        ...(query.action !== undefined ? { action: query.action } : {}),
        ...(query.actor_type !== undefined ? { actorType: query.actor_type } : {}),
        ...(query.stream_id !== undefined ? { streamId: query.stream_id } : {}),
        ...(query.from !== undefined ? { from: query.from } : {}),
        ...(query.to !== undefined ? { to: query.to } : {}),
      });

      const contentType =
        result.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8";

      const body = Readable.from(
        (async function* () {
          for await (const chunk of result.stream) {
            yield chunk;
          }
        })(),
      );

      return reply
        .status(200)
        .header("content-type", contentType)
        .header("x-audit-export-truncated", result.truncated ? "true" : "false")
        .header("x-audit-export-max-rows", String(AUDIT_EXPORT_MAX_ROWS))
        .header("cache-control", "no-store")
        .send(body);
    } catch (err) {
      return mapAuditError(
        reply,
        request,
        err,
        "/v1/audit/export",
        "Failed to export audit entries",
      );
    }
  });
}
