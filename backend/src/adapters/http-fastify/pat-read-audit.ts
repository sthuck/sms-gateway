import type { FastifyRequest } from "fastify";
import { InfrastructureError } from "../../domain/errors.js";

/**
 * Append a single PAT read audit row (STH-30).
 * Never records CF-Access headers, PAT secrets, or pairing payloads.
 */
export async function appendPatReadAudit(
  request: FastifyRequest,
  input: {
    action: "message.read" | "stream.messages.read";
    messageCount: number;
    streamId?: string | null;
  },
): Promise<void> {
  if (request.auth?.authMethod !== "pat" || !request.auth.patTokenId || !request.ownerId) {
    return;
  }
  const audit = request.server.auditRepository;
  if (!audit) {
    throw new InfrastructureError("audit repository is not configured");
  }

  const ipRaw = request.ip?.trim();
  const ip = ipRaw && /^[0-9a-fA-F:.]+$/.test(ipRaw) ? ipRaw : null;
  const uaRaw = request.headers["user-agent"];
  const userAgent = typeof uaRaw === "string" && uaRaw.length > 0 ? uaRaw.slice(0, 512) : null;

  await audit.append({
    ownerId: request.ownerId,
    actorType: "pat",
    actorId: request.auth.patTokenId,
    action: input.action,
    messageCount: input.messageCount,
    streamId: input.streamId ?? null,
    targetType: "owner_access_token",
    targetId: request.auth.patTokenId,
    ip,
    userAgent,
    metadata: {},
  });
}
