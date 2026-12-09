import type { SenderCategory } from "../../domain/ai/optout-pattern.js";
import type { AiEvalResult } from "../../domain/stream/evaluator.js";

/**
 * Outbound port for the Phase 5 LLM classifier (STH-31).
 *
 * No real provider is wired yet. Callers MUST pass only redacted body text and
 * a sender category — never raw OTPs, card numbers, or raw sender strings.
 */
export type ClassifierClientInput = {
  redactedBody: string;
  senderCategory: SenderCategory;
  aiPrompt: string | null;
};

export interface ClassifierClient {
  classify(input: ClassifierClientInput): Promise<AiEvalResult>;
}

/** Placeholder provider — never matches. */
export class NoopClassifierClient implements ClassifierClient {
  async classify(_input: ClassifierClientInput): Promise<AiEvalResult> {
    return { matched: false, confidence: null };
  }
}
