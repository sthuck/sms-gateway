import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import type {
  CreateStream,
  DeleteStream,
  GetStream,
  InviteStreamShare,
  LeaveStreamShare,
  ListIncomingShares,
  ListStreamMessages,
  ListStreamShares,
  ListStreams,
  PreviewStream,
  RespondStreamShare,
  RevokeStreamShare,
  UpdateStream,
} from "../../application/use-cases/index.js";
import { ShareError } from "../../domain/share/index.js";
import { StreamError } from "../../domain/stream/errors.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import { buildProblem, type ProblemCode } from "./problems.js";

export type StreamUseCases = {
  createStream: CreateStream | null;
  listStreams: ListStreams | null;
  getStream: GetStream | null;
  updateStream: UpdateStream | null;
  deleteStream: DeleteStream | null;
  previewStream: PreviewStream | null;
  listStreamMessages: ListStreamMessages | null;
  inviteStreamShare: InviteStreamShare | null;
  listStreamShares: ListStreamShares | null;
  revokeStreamShare: RevokeStreamShare | null;
  listIncomingShares: ListIncomingShares | null;
  respondStreamShare: RespondStreamShare | null;
  leaveStreamShare: LeaveStreamShare | null;
};

declare module "fastify" {
  interface FastifyInstance {
    streamUseCases: StreamUseCases | null;
  }
}

export type StreamPluginOptions = {
  useCases?: StreamUseCases | null | undefined;
};

async function streamPluginImpl(app: FastifyInstance, opts: StreamPluginOptions): Promise<void> {
  app.decorate("streamUseCases", opts.useCases ?? null);
}

export const streamPlugin = fp(streamPluginImpl, {
  name: "sms-gateway-streams",
});

export function mapStreamError(
  reply: FastifyReply,
  request: FastifyRequest,
  err: unknown,
): FastifyReply {
  if (isInfrastructureError(err) || err instanceof InfrastructureError) {
    throw err;
  }
  if (!(err instanceof StreamError)) {
    throw err;
  }
  const instance = request.url.split("?")[0] ?? request.url;
  const problem = buildProblem(err.code as ProblemCode, err.status, err.message, { instance });
  const body = err.errors && err.errors.length > 0 ? { ...problem, errors: err.errors } : problem;
  return reply
    .status(err.status)
    .header("content-type", "application/problem+json; charset=utf-8")
    .send(body);
}

export function mapShareError(
  reply: FastifyReply,
  request: FastifyRequest,
  err: unknown,
): FastifyReply {
  if (isInfrastructureError(err) || err instanceof InfrastructureError) {
    throw err;
  }
  if (!(err instanceof ShareError)) {
    throw err;
  }
  const instance = request.url.split("?")[0] ?? request.url;
  const headers: Record<string, string | number> = {};
  if (err.retryAfterSec !== undefined) {
    headers["Retry-After"] = err.retryAfterSec;
  }
  const problem = buildProblem(err.code as ProblemCode, err.status, err.message, {
    instance,
    retryable: err.retryable,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  });
  if (Object.keys(headers).length > 0) {
    for (const [key, value] of Object.entries(headers)) {
      void reply.header(key, value);
    }
  }
  const body = err.errors && err.errors.length > 0 ? { ...problem, errors: err.errors } : problem;
  return reply
    .status(err.status)
    .header("content-type", "application/problem+json; charset=utf-8")
    .send(body);
}
