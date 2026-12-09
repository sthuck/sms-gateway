import {
  DecryptionError,
  InfrastructureError,
  isDecryptionError,
  isInfrastructureError,
} from "../../domain/errors.js";
import type { PrepareForClassifierResult, PreparedForAi } from "../../domain/ai/index.js";
import {
  evaluateStreamPipeline,
  type AiEvaluator,
  type RuleEvaluator,
  type StreamEvalMatch,
} from "../../domain/stream/evaluator.js";
import type { StreamRule } from "../../domain/stream/types.js";
import type { BodyCodec } from "../../ports/outbound/body-codec.js";
import type { MembershipNotifier } from "../../ports/outbound/membership-notifier.js";
import type { MessageRepository } from "../../ports/outbound/message-repository.js";
import type { StreamRepository } from "../../ports/outbound/stream-repository.js";
import type { PrepareForClassifier } from "./prepare-for-classifier.js";

export type ClassifyMessageDeps = {
  messages: MessageRepository;
  streams: StreamRepository;
  bodyCodec: BodyCodec;
  ruleEvaluator: RuleEvaluator;
  aiEvaluator: AiEvaluator;
  notifier: MembershipNotifier;
  /** STH-29 gate — required so AI never sees raw OTP/card or opted-out senders. */
  prepareForClassifier: PrepareForClassifier;
};

export type ClassifyMessageInput = {
  ownerId: string;
  messageId: string;
};

export type SkippedStream = {
  streamId: string;
  reason: string;
};

export type ClassifyMessageResult = {
  /** False when the message is absent under RLS (deleted / wrong owner). */
  messageFound: boolean;
  matches: StreamEvalMatch[];
  skippedStreams: SkippedStream[];
  /** New memberships that triggered the notify hook. */
  notified: number;
  /** True when the sender matched an AI opt-out (AI stage skipped). */
  aiSkippedOptout: boolean;
};

function isStreamRuleArray(value: unknown): value is StreamRule[] {
  return Array.isArray(value);
}

/**
 * Live classification for `message.created` (STH-24 / STH-29).
 *
 * Loads the owner's streams, decrypts the body once, runs prepareForClassifier
 * (opt-out + redaction), evaluates the rules→AI pipeline per stream (AI only
 * receives `PreparedForAi`), writes memberships idempotently, and notifies
 * only for newly inserted rows.
 */
export class ClassifyMessage {
  constructor(private readonly deps: ClassifyMessageDeps) {}

  async execute(input: ClassifyMessageInput): Promise<ClassifyMessageResult> {
    try {
      const message = await this.deps.messages.findById(input.ownerId, input.messageId);
      if (!message) {
        return {
          messageFound: false,
          matches: [],
          skippedStreams: [],
          notified: 0,
          aiSkippedOptout: false,
        };
      }

      const body = await this.deps.bodyCodec.decode(
        {
          ownerId: message.ownerId,
          deviceId: message.deviceId,
          deviceMsgId: message.deviceMsgId,
        },
        message.bodyCiphertext,
      );

      const view = {
        id: message.id,
        sender: message.sender,
        body,
        deviceId: message.deviceId,
        simSlot: message.simSlot,
      };

      const preparedResult: PrepareForClassifierResult =
        await this.deps.prepareForClassifier.execute({
          ownerId: input.ownerId,
          sender: message.sender,
          body,
        });
      const preparedForAi: PreparedForAi | null =
        preparedResult.action === "classify" ? preparedResult.prepared : null;
      const aiSkippedOptout = preparedResult.action === "skip";

      const streams = await this.deps.streams.listAll(input.ownerId);
      const matches: StreamEvalMatch[] = [];
      const skippedStreams: SkippedStream[] = [];

      for (const stream of streams) {
        if (!isStreamRuleArray(stream.rulesJson)) {
          skippedStreams.push({ streamId: stream.id, reason: "malformed_rules_json" });
          continue;
        }

        const outcome = await evaluateStreamPipeline(
          {
            id: stream.id,
            mode: stream.mode,
            rulesJson: stream.rulesJson,
            aiPrompt: stream.aiPrompt,
            version: stream.version,
          },
          view,
          this.deps.ruleEvaluator,
          this.deps.aiEvaluator,
          preparedForAi,
        );

        if (outcome.kind === "error") {
          skippedStreams.push({ streamId: stream.id, reason: outcome.reason });
          continue;
        }
        if (outcome.kind === "no_match") {
          continue;
        }
        matches.push(outcome.match);
      }

      let notified = 0;
      for (const match of matches) {
        const result = await this.deps.streams.addMemberships({
          ownerId: input.ownerId,
          streamId: match.streamId,
          items: [
            {
              messageId: input.messageId,
              matchedBy: match.matchedBy,
              confidence: match.confidence,
              streamVersion: match.streamVersion,
            },
          ],
        });
        if (!result) {
          skippedStreams.push({ streamId: match.streamId, reason: "stream_absent" });
          continue;
        }
        for (const row of result.inserted) {
          await this.deps.notifier.notifyMembershipCreated({
            ownerId: input.ownerId,
            streamId: match.streamId,
            messageId: row.messageId,
            matchedBy: row.matchedBy,
            confidence: row.confidence,
            streamVersion: row.streamVersion,
            membershipSeq: row.membershipSeq,
          });
          notified += 1;
        }
      }

      return {
        messageFound: true,
        matches,
        skippedStreams,
        notified,
        aiSkippedOptout,
      };
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      if (isDecryptionError(err) || err instanceof DecryptionError) throw err;
      throw InfrastructureError.wrap(err, "message classification failed");
    }
  }
}
