import type { Pool } from "pg";
import { ClassifyMessage } from "../application/use-cases/classify-message.js";
import type { PrepareForClassifier } from "../application/use-cases/prepare-for-classifier.js";
import {
  DefaultRuleEvaluator,
  NoopAiEvaluator,
  type AiEvaluator,
  type RuleEvaluator,
} from "../domain/stream/evaluator.js";
import type { EncryptionConfig } from "../adapters/key-wrapper/config.js";
import { PgMessageRepository } from "../adapters/db-postgres/message-repository.js";
import { PgStreamRepository } from "../adapters/db-postgres/stream-repository.js";
import { NoopMembershipNotifier } from "../adapters/notify/index.js";
import {
  createMessageCreatedHandler,
  type OwnerJobHandler,
} from "../adapters/queue-pgboss/index.js";
import type { MessageCreatedEvent } from "../adapters/queue-pgboss/events.js";
import type { QueuePublisher } from "../ports/outbound/queue-publisher.js";
import { Re2SafeRegexCompiler } from "../adapters/re2/index.js";
import type { MembershipNotifier } from "../ports/outbound/membership-notifier.js";
import type { BodyCodec } from "../ports/outbound/body-codec.js";
import { buildAiOptoutStack } from "./build-ai-optout.js";
import { buildEncryptionStack } from "./build-encryption.js";

export type WorkerStack = {
  handleMessageCreated: OwnerJobHandler<MessageCreatedEvent>;
  classifyMessage: ClassifyMessage;
  bodyCodec: BodyCodec;
};

export type BuildWorkerStackOptions = {
  pool: Pool;
  queuePublisher: QueuePublisher;
  encryption: EncryptionConfig;
  /** Override for tests. */
  bodyCodec?: BodyCodec;
  ruleEvaluator?: RuleEvaluator;
  aiEvaluator?: AiEvaluator;
  notifier?: MembershipNotifier;
  prepareForClassifier?: PrepareForClassifier;
  /** Opt-out phone region (defaults to IL / STH-111). */
  defaultPhoneRegion?: string;
};

export function buildWorkerStack(options: BuildWorkerStackOptions): WorkerStack {
  const encryption = buildEncryptionStack({
    config: options.encryption,
    pool: options.pool,
    ...(options.bodyCodec ? { bodyCodec: options.bodyCodec } : {}),
  });
  const messages = new PgMessageRepository(options.pool, options.queuePublisher);
  const streams = new PgStreamRepository(options.pool, options.queuePublisher);
  const regex = new Re2SafeRegexCompiler();
  const ruleEvaluator = options.ruleEvaluator ?? new DefaultRuleEvaluator(regex.compile);
  const aiEvaluator = options.aiEvaluator ?? new NoopAiEvaluator();
  const notifier = options.notifier ?? new NoopMembershipNotifier();

  const prepareForClassifier =
    options.prepareForClassifier ??
    buildAiOptoutStack({
      pool: options.pool,
      ...(options.defaultPhoneRegion ? { defaultRegion: options.defaultPhoneRegion } : {}),
    }).prepareForClassifier;

  if (!prepareForClassifier) {
    throw new Error("PrepareForClassifier is required for the worker classify stack");
  }

  const classifyMessage = new ClassifyMessage({
    messages,
    streams,
    bodyCodec: encryption.bodyCodec,
    ruleEvaluator,
    aiEvaluator,
    notifier,
    prepareForClassifier,
  });

  return {
    classifyMessage,
    bodyCodec: encryption.bodyCodec,
    handleMessageCreated: createMessageCreatedHandler({ classifyMessage }),
  };
}
