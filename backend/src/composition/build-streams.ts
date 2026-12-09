import type { Pool } from "pg";
import {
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
} from "../application/use-cases/index.js";
import type { StreamUseCases } from "../adapters/http-fastify/stream-plugin.js";
import { IdentityBodyCodec } from "../adapters/body-codec/index.js";
import {
  PgAuditRepository,
  PgMessageRepository,
  PgShareInviteRateLimiter,
  PgShareRepository,
  PgStreamRepository,
  PgUserRepository,
} from "../adapters/db-postgres/index.js";
import { Re2SafeRegexCompiler } from "../adapters/re2/index.js";
import type { BodyCodec } from "../ports/outbound/body-codec.js";
import type { QueuePublisher } from "../ports/outbound/queue-publisher.js";
import type { SafeRegexCompiler } from "../ports/outbound/safe-regex.js";

export type StreamStack = {
  useCases: StreamUseCases | null;
};

export type BuildStreamStackOptions = {
  pool: Pool | null;
  queuePublisher?: QueuePublisher | null;
  regex?: SafeRegexCompiler;
  bodyCodec?: BodyCodec;
};

export function buildStreamStack(options: BuildStreamStackOptions): StreamStack {
  const { pool } = options;
  const queuePublisher = options.queuePublisher ?? null;
  if (!pool || !queuePublisher) {
    return { useCases: null };
  }

  const streams = new PgStreamRepository(pool, queuePublisher);
  const messages = new PgMessageRepository(pool, queuePublisher);
  const shares = new PgShareRepository(pool);
  const users = new PgUserRepository(pool);
  const audit = new PgAuditRepository(pool);
  const shareInviteRateLimiter = new PgShareInviteRateLimiter(pool);
  const regex = options.regex ?? new Re2SafeRegexCompiler();
  const bodyCodec = options.bodyCodec ?? new IdentityBodyCodec();
  return {
    useCases: {
      createStream: new CreateStream({ streams, regex }),
      listStreams: new ListStreams({ streams }),
      getStream: new GetStream({ streams }),
      updateStream: new UpdateStream({ streams, regex }),
      deleteStream: new DeleteStream({ streams }),
      previewStream: new PreviewStream({ messages, bodyCodec, regex }),
      listStreamMessages: new ListStreamMessages({ streams, bodyCodec }),
      inviteStreamShare: new InviteStreamShare({
        shares,
        users,
        audit,
        rateLimiter: shareInviteRateLimiter,
      }),
      listStreamShares: new ListStreamShares({ shares }),
      revokeStreamShare: new RevokeStreamShare({ shares, audit }),
      listIncomingShares: new ListIncomingShares({ shares }),
      respondStreamShare: new RespondStreamShare({ shares, users, audit }),
      leaveStreamShare: new LeaveStreamShare({ shares, users, audit }),
    },
  };
}
