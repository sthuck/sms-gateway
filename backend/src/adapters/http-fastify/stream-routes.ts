import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Stream } from "../../domain/stream/types.js";
import { STREAM_MODES } from "../../domain/stream/types.js";
import { StreamError } from "../../domain/stream/errors.js";
import { ShareError } from "../../domain/share/index.js";
import type { IncomingShare, StreamShare } from "../../domain/share/types.js";
import {
  DecryptionError,
  InfrastructureError,
  isDecryptionError,
  isInfrastructureError,
} from "../../domain/errors.js";
import {
  DEFAULT_STREAM_LIST_LIMIT,
  type ListedStream,
} from "../../application/use-cases/list-streams.js";
import { DEFAULT_STREAM_MESSAGES_LIMIT } from "../../application/use-cases/list-stream-messages.js";
import { DEFAULT_PREVIEW_LIMIT } from "../../application/use-cases/preview-stream.js";
import { requireOwnerReadAuth, requireOwnerWriteAuth } from "./auth-plugin.js";
import { appendPatReadAudit } from "./pat-read-audit.js";
import { mapShareError, mapStreamError } from "./stream-plugin.js";
import { sendProblem } from "./problems.js";
import { listStreamMessagesQuerySchema, sendInvalidQuery } from "./query-params.js";

function clientIp(request: FastifyRequest): string | null {
  const ip = request.ip?.trim();
  if (!ip || !/^[0-9a-fA-F:.]+$/.test(ip)) {
    return null;
  }
  return ip;
}

function toShareDto(share: StreamShare) {
  return {
    id: share.id,
    stream_id: share.streamId,
    invitee_email: share.inviteeEmail,
    status: share.status,
    invited_at: share.invitedAt.toISOString(),
    expires_at: share.expiresAt.toISOString(),
    accepted_at: share.acceptedAt ? share.acceptedAt.toISOString() : null,
    ended_at: share.endedAt ? share.endedAt.toISOString() : null,
    last_read_at: share.lastReadAt ? share.lastReadAt.toISOString() : null,
  };
}

function toIncomingShareDto(share: IncomingShare) {
  return {
    id: share.shareId,
    stream_id: share.streamId,
    stream_name: share.streamName,
    status: share.status,
    invited_at: share.invitedAt.toISOString(),
    expires_at: share.expiresAt.toISOString(),
    accepted_at: share.acceptedAt ? share.acceptedAt.toISOString() : null,
    owner: {
      display_name: share.ownerDisplayName,
      email: share.ownerEmail,
    },
  };
}

const inviteBodySchema = z
  .object({
    email: z.string(),
  })
  .strict();

const modeSchema = z.enum(STREAM_MODES);

const createBodySchema = z
  .object({
    name: z.string(),
    mode: modeSchema,
    rules_json: z.unknown().optional(),
    ai_prompt: z.string().nullable().optional(),
  })
  .strict();

const patchBodySchema = z
  .object({
    name: z.string().optional(),
    mode: modeSchema.optional(),
    rules_json: z.unknown().optional(),
    ai_prompt: z.string().nullable().optional(),
  })
  .strict();

const previewBodySchema = z
  .object({
    mode: modeSchema,
    rules_json: z.unknown().optional(),
    ai_prompt: z.string().nullable().optional(),
    limit: z.number().int().optional(),
  })
  .strict();

function toOwnedDto(stream: Stream) {
  return {
    id: stream.id,
    name: stream.name,
    mode: stream.mode,
    rules_json: stream.rulesJson,
    ai_prompt: stream.aiPrompt,
    version: stream.version,
    backfill_status: stream.backfillStatus,
    shared: false as const,
    created_at: stream.createdAt.toISOString(),
    updated_at: stream.updatedAt.toISOString(),
  };
}

function toListedDto(stream: ListedStream) {
  if (stream.shared) {
    return {
      id: stream.id,
      name: stream.name,
      mode: stream.mode,
      version: stream.version,
      backfill_status: stream.backfillStatus,
      shared: true as const,
      owner: {
        display_name: stream.owner.displayName,
        email: stream.owner.email,
      },
      created_at: stream.createdAt.toISOString(),
      updated_at: stream.updatedAt.toISOString(),
    };
  }
  return toOwnedDto(stream);
}

export async function streamRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/streams:preview", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const preview = app.streamUseCases?.previewStream ?? null;
    if (!preview) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/streams:preview",
      });
    }

    const parsed = previewBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendProblem(reply, "invalid_request", 400, "Malformed preview body", {
        instance: "/v1/streams:preview",
      });
    }

    try {
      const previewInput: {
        ownerId: string;
        mode: (typeof STREAM_MODES)[number];
        rulesJson?: unknown;
        aiPrompt?: string | null;
        limit?: number;
      } = {
        ownerId: request.ownerId!,
        mode: parsed.data.mode,
      };
      if (parsed.data.rules_json !== undefined) previewInput.rulesJson = parsed.data.rules_json;
      if (parsed.data.ai_prompt !== undefined) previewInput.aiPrompt = parsed.data.ai_prompt;
      if (parsed.data.limit !== undefined) previewInput.limit = parsed.data.limit;

      const result = await preview.execute(previewInput);
      return reply.status(200).send({
        matches: result.matches.map((m) => ({
          message_id: m.messageId,
          sender: m.sender,
          received_at: m.receivedAt.toISOString(),
          body_snippet: m.bodySnippet,
          matched_rule: m.matchedRule
            ? { path: m.matchedRule.path, type: m.matchedRule.type }
            : null,
        })),
        evaluated: result.evaluated,
        matched: result.matched,
        ai_evaluated: result.aiEvaluated,
        note: result.note,
        limit: previewInput.limit ?? DEFAULT_PREVIEW_LIMIT,
      });
    } catch (err) {
      if (err instanceof StreamError) {
        return mapStreamError(reply, request, err);
      }
      if (isDecryptionError(err) || err instanceof DecryptionError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream preview decrypt failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to decrypt message body", {
          retryable: false,
          instance: "/v1/streams:preview",
        });
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream preview failed",
        );
        return sendProblem(reply, "service_unavailable", 503, "Failed to preview stream", {
          retryable: true,
          instance: "/v1/streams:preview",
        });
      }
      throw err;
    }
  });

  app.get("/v1/streams", { preHandler: requireOwnerReadAuth }, async (request, reply) => {
    const list = app.streamUseCases?.listStreams ?? null;
    if (!list) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/streams",
      });
    }

    const rawLimit = (request.query as { limit?: string }).limit;
    const listInput: { ownerId: string; limit?: number } = { ownerId: request.ownerId! };
    if (rawLimit !== undefined) {
      listInput.limit = Number(rawLimit);
    }

    try {
      const streams = await list.execute(listInput);
      return reply.status(200).send({
        streams: streams.map(toListedDto),
        limit: listInput.limit ?? DEFAULT_STREAM_LIST_LIMIT,
      });
    } catch (err) {
      if (err instanceof StreamError) {
        return mapStreamError(reply, request, err);
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream list failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to list streams", {
          retryable: true,
          instance: "/v1/streams",
        });
      }
      throw err;
    }
  });

  app.post("/v1/streams", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const create = app.streamUseCases?.createStream ?? null;
    if (!create) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/streams",
      });
    }

    const parsed = createBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendProblem(reply, "invalid_request", 400, "Malformed stream body", {
        instance: "/v1/streams",
      });
    }

    try {
      const createInput: {
        ownerId: string;
        name: string;
        mode: (typeof STREAM_MODES)[number];
        rulesJson?: unknown;
        aiPrompt?: string | null;
      } = {
        ownerId: request.ownerId!,
        name: parsed.data.name,
        mode: parsed.data.mode,
      };
      if (parsed.data.rules_json !== undefined) createInput.rulesJson = parsed.data.rules_json;
      if (parsed.data.ai_prompt !== undefined) createInput.aiPrompt = parsed.data.ai_prompt;
      const stream = await create.execute(createInput);
      return reply.status(201).send(toOwnedDto(stream));
    } catch (err) {
      if (err instanceof StreamError) {
        return mapStreamError(reply, request, err);
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream create failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to create stream", {
          retryable: true,
          instance: "/v1/streams",
        });
      }
      throw err;
    }
  });

  app.get("/v1/streams/:id", { preHandler: requireOwnerReadAuth }, async (request, reply) => {
    const get = app.streamUseCases?.getStream ?? null;
    if (!get) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/streams",
      });
    }
    const { id } = request.params as { id: string };
    try {
      const stream = await get.execute({ ownerId: request.ownerId!, streamId: id });
      return reply.status(200).send(toListedDto(stream));
    } catch (err) {
      if (err instanceof StreamError) {
        return mapStreamError(reply, request, err);
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream get failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to get stream", {
          retryable: true,
          instance: `/v1/streams/${id}`,
        });
      }
      throw err;
    }
  });

  app.patch("/v1/streams/:id", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const update = app.streamUseCases?.updateStream ?? null;
    if (!update) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/streams",
      });
    }
    const { id } = request.params as { id: string };
    const parsed = patchBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return sendProblem(reply, "invalid_request", 400, "Malformed stream body", {
        instance: `/v1/streams/${id}`,
      });
    }

    try {
      const updateInput: {
        ownerId: string;
        streamId: string;
        name?: string;
        mode?: (typeof STREAM_MODES)[number];
        rulesJson?: unknown;
        aiPrompt?: string | null;
      } = {
        ownerId: request.ownerId!,
        streamId: id,
      };
      if (parsed.data.name !== undefined) updateInput.name = parsed.data.name;
      if (parsed.data.mode !== undefined) updateInput.mode = parsed.data.mode;
      if (parsed.data.rules_json !== undefined) updateInput.rulesJson = parsed.data.rules_json;
      if (parsed.data.ai_prompt !== undefined) updateInput.aiPrompt = parsed.data.ai_prompt;
      const stream = await update.execute(updateInput);
      return reply.status(200).send(toOwnedDto(stream));
    } catch (err) {
      if (err instanceof StreamError) {
        return mapStreamError(reply, request, err);
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream update failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to update stream", {
          retryable: true,
          instance: `/v1/streams/${id}`,
        });
      }
      throw err;
    }
  });

  app.delete("/v1/streams/:id", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const del = app.streamUseCases?.deleteStream ?? null;
    if (!del) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/streams",
      });
    }
    const { id } = request.params as { id: string };
    try {
      await del.execute({ ownerId: request.ownerId!, streamId: id });
      return reply.status(204).send();
    } catch (err) {
      if (err instanceof StreamError) {
        return mapStreamError(reply, request, err);
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "stream delete failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to delete stream", {
          retryable: true,
          instance: `/v1/streams/${id}`,
        });
      }
      throw err;
    }
  });

  app.get(
    "/v1/streams/:id/messages",
    { preHandler: requireOwnerReadAuth },
    async (request, reply) => {
      const listMessages = app.streamUseCases?.listStreamMessages ?? null;
      if (!listMessages) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/streams",
        });
      }
      const { id } = request.params as { id: string };
      const parsedQuery = listStreamMessagesQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        return sendInvalidQuery(reply, `/v1/streams/${id}/messages`, parsedQuery);
      }
      const query = parsedQuery.data;
      const listInput: {
        ownerId: string;
        streamId: string;
        limit?: number;
        cursor?: string;
        order?: "received_at" | "sequence";
        clientIp: string | null;
        q?: string;
      } = {
        ownerId: request.ownerId!,
        streamId: id,
        clientIp: clientIp(request),
      };
      if (query.limit !== undefined) listInput.limit = Number(query.limit);
      if (query.cursor !== undefined) listInput.cursor = query.cursor;
      if (query.q !== undefined) listInput.q = query.q;
      if (query.order !== undefined) {
        if (query.order !== "received_at" && query.order !== "sequence") {
          return sendProblem(
            reply,
            "invalid_request",
            400,
            "order must be received_at or sequence",
            {
              retryable: false,
              instance: `/v1/streams/${id}/messages`,
              errors: [{ path: "order", message: "must be received_at or sequence" }],
            },
          );
        }
        listInput.order = query.order;
      }

      try {
        const result = await listMessages.execute(listInput);
        if (result.shared) {
          // share.read audit is written inside app.shared_stream_page — do not
          // double-count with a PAT stream.messages.read row.
          return reply.status(200).send({
            messages: result.messages.map((m) => ({
              id: m.id,
              sender: m.sender,
              body: m.body,
              received_at: m.receivedAt.toISOString(),
              direction: m.direction,
              membership_seq: m.membershipSeq,
            })),
            next_cursor: result.nextCursor,
            limit: result.limit ?? listInput.limit ?? DEFAULT_STREAM_MESSAGES_LIMIT,
            order: result.order,
          });
        }
        await appendPatReadAudit(request, {
          action: "stream.messages.read",
          messageCount: result.messages.length,
          streamId: id,
        });
        return reply.status(200).send({
          messages: result.messages.map((m) => ({
            id: m.id,
            sender: m.sender,
            body: m.body,
            received_at: m.receivedAt.toISOString(),
            device_id: m.deviceId,
            sim_slot: m.simSlot,
            direction: m.direction,
            matched_by: m.matchedBy,
            confidence: m.confidence,
            stream_version: m.streamVersion,
            membership_seq: m.membershipSeq,
          })),
          next_cursor: result.nextCursor,
          limit: result.limit ?? listInput.limit ?? DEFAULT_STREAM_MESSAGES_LIMIT,
          order: result.order,
        });
      } catch (err) {
        if (err instanceof StreamError) {
          return mapStreamError(reply, request, err);
        }
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isDecryptionError(err) || err instanceof DecryptionError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "stream messages decrypt failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to decrypt message body", {
            retryable: false,
            instance: `/v1/streams/${id}/messages`,
          });
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "stream messages list failed",
          );
          return sendProblem(reply, "service_unavailable", 503, "Failed to list stream messages", {
            retryable: true,
            instance: `/v1/streams/${id}/messages`,
          });
        }
        throw err;
      }
    },
  );

  app.get(
    "/v1/streams/:id/shares",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const listShares = app.streamUseCases?.listStreamShares ?? null;
      if (!listShares) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/streams",
        });
      }
      const { id } = request.params as { id: string };
      try {
        const shares = await listShares.execute({ ownerId: request.ownerId!, streamId: id });
        return reply.status(200).send({ shares: shares.map(toShareDto) });
      } catch (err) {
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "stream shares list failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to list stream shares", {
            retryable: true,
            instance: `/v1/streams/${id}/shares`,
          });
        }
        throw err;
      }
    },
  );

  app.post(
    "/v1/streams/:id/shares",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const invite = app.streamUseCases?.inviteStreamShare ?? null;
      if (!invite) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/streams",
        });
      }
      const { id } = request.params as { id: string };
      const parsed = inviteBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return sendProblem(reply, "invalid_request", 400, "Malformed share invite body", {
          instance: `/v1/streams/${id}/shares`,
        });
      }

      try {
        const body = await invite.execute({
          ownerId: request.ownerId!,
          streamId: id,
          email: parsed.data.email,
          clientIp: clientIp(request),
        });
        return reply.status(201).send(body);
      } catch (err) {
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "stream share invite failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to create stream share", {
            retryable: true,
            instance: `/v1/streams/${id}/shares`,
          });
        }
        throw err;
      }
    },
  );

  app.delete(
    "/v1/streams/:id/shares/:shareId",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const revoke = app.streamUseCases?.revokeStreamShare ?? null;
      if (!revoke) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/streams",
        });
      }
      const { id, shareId } = request.params as { id: string; shareId: string };
      try {
        await revoke.execute({
          ownerId: request.ownerId!,
          streamId: id,
          shareId,
          clientIp: clientIp(request),
        });
        return reply.status(204).send();
      } catch (err) {
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "stream share revoke failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to revoke stream share", {
            retryable: true,
            instance: `/v1/streams/${id}/shares/${shareId}`,
          });
        }
        throw err;
      }
    },
  );

  app.get("/v1/shares/incoming", { preHandler: requireOwnerWriteAuth }, async (request, reply) => {
    const listIncoming = app.streamUseCases?.listIncomingShares ?? null;
    if (!listIncoming) {
      return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
        retryable: true,
        instance: "/v1/shares/incoming",
      });
    }
    try {
      const shares = await listIncoming.execute({ viewerId: request.ownerId! });
      return reply.status(200).send({ shares: shares.map(toIncomingShareDto) });
    } catch (err) {
      if (err instanceof ShareError) {
        return mapShareError(reply, request, err);
      }
      if (isInfrastructureError(err) || err instanceof InfrastructureError) {
        request.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "incoming shares list failed",
        );
        return sendProblem(reply, "internal_error", 500, "Failed to list incoming shares", {
          retryable: true,
          instance: "/v1/shares/incoming",
        });
      }
      throw err;
    }
  });

  app.post(
    "/v1/shares/:shareId/accept",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const respond = app.streamUseCases?.respondStreamShare ?? null;
      if (!respond) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/shares",
        });
      }
      const { shareId } = request.params as { shareId: string };
      try {
        const share = await respond.execute({
          viewerId: request.ownerId!,
          shareId,
          accept: true,
          clientIp: clientIp(request),
        });
        return reply.status(200).send(toIncomingShareDto(share));
      } catch (err) {
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "share accept failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to accept share", {
            retryable: true,
            instance: `/v1/shares/${shareId}/accept`,
          });
        }
        throw err;
      }
    },
  );

  app.post(
    "/v1/shares/:shareId/decline",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const respond = app.streamUseCases?.respondStreamShare ?? null;
      if (!respond) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/shares",
        });
      }
      const { shareId } = request.params as { shareId: string };
      try {
        const share = await respond.execute({
          viewerId: request.ownerId!,
          shareId,
          accept: false,
          clientIp: clientIp(request),
        });
        return reply.status(200).send(toIncomingShareDto(share));
      } catch (err) {
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "share decline failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to decline share", {
            retryable: true,
            instance: `/v1/shares/${shareId}/decline`,
          });
        }
        throw err;
      }
    },
  );

  app.delete(
    "/v1/shares/:shareId",
    { preHandler: requireOwnerWriteAuth },
    async (request, reply) => {
      const leave = app.streamUseCases?.leaveStreamShare ?? null;
      if (!leave) {
        return sendProblem(reply, "service_unavailable", 503, "Database is not configured", {
          retryable: true,
          instance: "/v1/shares",
        });
      }
      const { shareId } = request.params as { shareId: string };
      try {
        await leave.execute({
          viewerId: request.ownerId!,
          shareId,
          clientIp: clientIp(request),
        });
        return reply.status(204).send();
      } catch (err) {
        if (err instanceof ShareError) {
          return mapShareError(reply, request, err);
        }
        if (isInfrastructureError(err) || err instanceof InfrastructureError) {
          request.log.error(
            { err: err instanceof Error ? err.message : String(err) },
            "share leave failed",
          );
          return sendProblem(reply, "internal_error", 500, "Failed to leave share", {
            retryable: true,
            instance: `/v1/shares/${shareId}`,
          });
        }
        throw err;
      }
    },
  );
}
