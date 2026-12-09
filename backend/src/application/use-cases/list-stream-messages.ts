import { StreamError } from "../../domain/stream/errors.js";
import {
  decodeStreamMessageCursor,
  decodeStreamResumeCursor,
  encodeStreamMessageCursor,
  encodeStreamResumeCursor,
  type StreamMessageCursor,
} from "../../domain/stream/cursor.js";
import {
  DecryptionError,
  InfrastructureError,
  isDecryptionError,
  isInfrastructureError,
} from "../../domain/errors.js";
import type { BodyCodec } from "../../ports/outbound/body-codec.js";
import type {
  StreamMatchedBy,
  StreamMessageOrder,
  StreamRepository,
} from "../../ports/outbound/stream-repository.js";
import type { MessageDirection } from "../../domain/message/types.js";

export const DEFAULT_STREAM_MESSAGES_LIMIT = 50;
export const MAX_STREAM_MESSAGES_LIMIT = 200;

export const STREAM_MESSAGE_ORDERS = ["received_at", "sequence"] as const;

export type ListStreamMessagesDeps = {
  streams: StreamRepository;
  bodyCodec: BodyCodec;
};

export type ListStreamMessagesInput = {
  ownerId: string;
  streamId: string;
  limit?: number;
  /** Default `received_at` (browse). `sequence` is resume/poll order. */
  order?: StreamMessageOrder;
  cursor?: string;
};

export type StreamMessageDto = {
  id: string;
  sender: string;
  body: string;
  receivedAt: Date;
  deviceId: string;
  simSlot: number | null;
  direction: MessageDirection;
  matchedBy: StreamMatchedBy;
  confidence: number | null;
  streamVersion: number;
  membershipSeq: number;
};

export type ListStreamMessagesResult = {
  messages: StreamMessageDto[];
  nextCursor: string | null;
  limit: number;
  order: StreamMessageOrder;
};

export class ListStreamMessages {
  constructor(private readonly deps: ListStreamMessagesDeps) {}

  async execute(input: ListStreamMessagesInput): Promise<ListStreamMessagesResult> {
    const limit = input.limit ?? DEFAULT_STREAM_MESSAGES_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STREAM_MESSAGES_LIMIT) {
      throw new StreamError(
        "invalid_request",
        400,
        `limit must be an integer between 1 and ${MAX_STREAM_MESSAGES_LIMIT}`,
        {
          errors: [
            {
              path: "limit",
              message: `must be an integer between 1 and ${MAX_STREAM_MESSAGES_LIMIT}`,
            },
          ],
        },
      );
    }

    const order: StreamMessageOrder = input.order ?? "received_at";
    if (order !== "received_at" && order !== "sequence") {
      throw new StreamError("invalid_request", 400, "order must be received_at or sequence", {
        errors: [{ path: "order", message: "must be received_at or sequence" }],
      });
    }

    try {
      if (order === "sequence") {
        return await this.executeResume(input, limit);
      }
      return await this.executeBrowse(input, limit);
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      if (isDecryptionError(err) || err instanceof DecryptionError) throw err;
      if (err instanceof StreamError) throw err;
      throw InfrastructureError.wrap(err, "stream messages list failed");
    }
  }

  private async executeBrowse(
    input: ListStreamMessagesInput,
    limit: number,
  ): Promise<ListStreamMessagesResult> {
    let cursor: StreamMessageCursor | undefined;
    if (input.cursor !== undefined) {
      const parsed = decodeStreamMessageCursor(input.cursor);
      if (!parsed.ok) {
        throw new StreamError("invalid_request", 400, `cursor ${parsed.message}`, {
          errors: [{ path: "cursor", message: parsed.message }],
        });
      }
      cursor = parsed.value;
    }

    const listInput =
      cursor === undefined
        ? {
            ownerId: input.ownerId,
            streamId: input.streamId,
            limit: limit + 1,
            order: "received_at" as const,
          }
        : {
            ownerId: input.ownerId,
            streamId: input.streamId,
            limit: limit + 1,
            order: "received_at" as const,
            cursor,
          };

    const result = await this.deps.streams.listMessages(listInput);
    if (result.messages === null) {
      throw new StreamError("not_found", 404, "Stream not found");
    }

    const page = result.messages;
    const hasMore = page.length > limit;
    const slice = hasMore ? page.slice(0, limit) : page;
    const last = slice[slice.length - 1];
    const nextCursor =
      hasMore && last ? encodeStreamMessageCursor({ t: last.receivedAtUs, id: last.id }) : null;

    return {
      messages: await this.decodePage(input.ownerId, slice),
      nextCursor,
      limit,
      order: "received_at",
    };
  }

  private async executeResume(
    input: ListStreamMessagesInput,
    limit: number,
  ): Promise<ListStreamMessagesResult> {
    let afterSeq = 0;
    if (input.cursor !== undefined) {
      const parsed = decodeStreamResumeCursor(input.cursor);
      if (!parsed.ok) {
        throw new StreamError("invalid_request", 400, `cursor ${parsed.message}`, {
          errors: [{ path: "cursor", message: parsed.message }],
        });
      }
      afterSeq = parsed.value.s;
    }

    const result = await this.deps.streams.listMessages({
      ownerId: input.ownerId,
      streamId: input.streamId,
      limit: limit + 1,
      order: "sequence",
      afterSeq,
    });
    if (result.messages === null) {
      throw new StreamError("not_found", 404, "Stream not found");
    }

    const page = result.messages;
    const hasMore = page.length > limit;
    const slice = hasMore ? page.slice(0, limit) : page;
    const last = slice[slice.length - 1];
    // Always return a resume cursor so clients can poll forever. High-water
    // mark is the last delivered seq, or the previous afterSeq when empty.
    const nextSeq = last ? last.membershipSeq : afterSeq;
    const nextCursor = encodeStreamResumeCursor({ s: nextSeq });

    return {
      messages: await this.decodePage(input.ownerId, slice),
      nextCursor,
      limit,
      order: "sequence",
    };
  }

  private async decodePage(
    ownerId: string,
    slice: Array<{
      id: string;
      sender: string;
      bodyCiphertext: Uint8Array;
      receivedAt: Date;
      deviceId: string;
      deviceMsgId: string;
      simSlot: number | null;
      direction: MessageDirection;
      matchedBy: StreamMatchedBy;
      confidence: number | null;
      streamVersion: number;
      membershipSeq: number;
    }>,
  ): Promise<StreamMessageDto[]> {
    const messages: StreamMessageDto[] = [];
    for (const row of slice) {
      messages.push({
        id: row.id,
        sender: row.sender,
        body: await this.deps.bodyCodec.decode(
          {
            ownerId,
            deviceId: row.deviceId,
            deviceMsgId: row.deviceMsgId,
          },
          row.bodyCiphertext,
        ),
        receivedAt: row.receivedAt,
        deviceId: row.deviceId,
        simSlot: row.simSlot,
        direction: row.direction,
        matchedBy: row.matchedBy,
        confidence: row.confidence,
        streamVersion: row.streamVersion,
        membershipSeq: row.membershipSeq,
      });
    }
    return messages;
  }
}
