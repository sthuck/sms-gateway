/**
 * Pure prepare step for classifier inputs (STH-29).
 * Redaction happens here so callers can log only the prepared payload.
 */

import { categorizeSender, type SenderCategory } from "./optout-pattern.js";
import { redactForClassifier } from "./redact.js";

const PREPARED_FOR_AI = Symbol("PreparedForAi");

/**
 * Opaque prepared classifier payload. Construct only via `toPreparedForAi`
 * / `prepareForClassifier` so `AiEvaluator` cannot accept a raw body/sender
 * (compile-time brand — STH-29 DMA).
 */
export type PreparedForAi = {
  readonly redactedBody: string;
  readonly senderCategory: SenderCategory;
  readonly [PREPARED_FOR_AI]: true;
};

/** Test / internal constructor — not part of the public domain/ai barrel. */
export function toPreparedForAi(input: {
  redactedBody: string;
  senderCategory: SenderCategory;
}): PreparedForAi {
  return {
    redactedBody: input.redactedBody,
    senderCategory: input.senderCategory,
    [PREPARED_FOR_AI]: true,
  };
}

export type PrepareForClassifierSkip = {
  action: "skip";
  reason: "sender_optout";
};

export type PrepareForClassifierReady = {
  action: "classify";
  prepared: PreparedForAi;
};

export type PrepareForClassifierResult = PrepareForClassifierSkip | PrepareForClassifierReady;

/**
 * Given opt-out match outcome + raw body/sender, build classifier input.
 * When `optedOut` is true the classifier must never be called.
 */
export function prepareForClassifier(input: {
  optedOut: boolean;
  body: string;
  sender: string;
}): PrepareForClassifierResult {
  if (input.optedOut) {
    return { action: "skip", reason: "sender_optout" };
  }
  return {
    action: "classify",
    prepared: toPreparedForAi({
      redactedBody: redactForClassifier(input.body),
      senderCategory: categorizeSender(input.sender),
    }),
  };
}
