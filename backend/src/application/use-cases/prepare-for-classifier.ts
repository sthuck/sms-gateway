import {
  anyOptoutMatches,
  normalizeSenderForOptoutMatch,
  prepareForClassifier as preparePure,
  type PrepareForClassifierResult,
  type PreparedForAi,
} from "../../domain/ai/index.js";
import type { FormatPhoneSender } from "../../domain/message/types.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { ClassifierClient } from "../../ports/outbound/classifier-client.js";
import type { SenderAiOptoutRepository } from "../../ports/outbound/sender-ai-optout-repository.js";
import type { AiEvalResult } from "../../domain/stream/evaluator.js";

export type PrepareForClassifierInput = {
  ownerId: string;
  sender: string;
  body: string;
};

export type PrepareForClassifierDeps = {
  optouts: SenderAiOptoutRepository;
  formatPhone: FormatPhoneSender;
  defaultRegion: string;
};

/**
 * Pipeline gate (STH-29): load owner opt-outs, skip when the sender matches,
 * otherwise return branded prepared input. The classifier is never
 * called from this use case — callers must honour `action: "skip"`.
 */
export class PrepareForClassifier {
  constructor(private readonly deps: PrepareForClassifierDeps) {}

  async execute(input: PrepareForClassifierInput): Promise<PrepareForClassifierResult> {
    try {
      const patterns = await this.deps.optouts.listNormalized(input.ownerId);
      const normalizedSender = normalizeSenderForOptoutMatch(
        input.sender,
        this.deps.defaultRegion,
        this.deps.formatPhone,
      );
      const optedOut = anyOptoutMatches(normalizedSender, patterns);
      return preparePure({
        optedOut,
        body: input.body,
        sender: input.sender,
      });
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "prepare for classifier failed");
    }
  }
}

export type RunClassifierGatedDeps = {
  prepare: PrepareForClassifier;
  client: ClassifierClient;
  /**
   * Optional sink for classifier-input diagnostics. Receives only the prepared
   * (redacted) payload — never the raw body. Used to prove redaction-before-log.
   */
  logClassifierInput?: (info: {
    ownerId: string;
    redactedBody: string;
    senderCategory: string;
  }) => void;
};

export type RunClassifierGatedInput = {
  ownerId: string;
  sender: string;
  body: string;
  aiPrompt: string | null;
};

export type RunClassifierGatedResult =
  | { outcome: "skipped"; reason: "sender_optout" }
  | { outcome: "classified"; result: AiEvalResult; prepared: PreparedForAi };

/**
 * Honour prepareForClassifier then call the classifier client only when allowed.
 * Logs (if configured) happen only after redaction.
 */
export class RunClassifierGated {
  constructor(private readonly deps: RunClassifierGatedDeps) {}

  async execute(input: RunClassifierGatedInput): Promise<RunClassifierGatedResult> {
    const prepared = await this.deps.prepare.execute({
      ownerId: input.ownerId,
      sender: input.sender,
      body: input.body,
    });

    if (prepared.action === "skip") {
      return { outcome: "skipped", reason: prepared.reason };
    }

    this.deps.logClassifierInput?.({
      ownerId: input.ownerId,
      redactedBody: prepared.prepared.redactedBody,
      senderCategory: prepared.prepared.senderCategory,
    });

    const result = await this.deps.client.classify({
      redactedBody: prepared.prepared.redactedBody,
      senderCategory: prepared.prepared.senderCategory,
      aiPrompt: input.aiPrompt,
    });

    return {
      outcome: "classified",
      result,
      prepared: prepared.prepared,
    };
  }
}
