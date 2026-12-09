/**
 * Pure prepare step for classifier inputs (STH-29).
 * Redaction happens here so callers can log only the prepared payload.
 */

import { categorizeSender, type SenderCategory } from "./optout-pattern.js";
import { redactForClassifier } from "./redact.js";

export type PrepareForClassifierSkip = {
  action: "skip";
  reason: "sender_optout";
};

export type PrepareForClassifierReady = {
  action: "classify";
  redactedBody: string;
  senderCategory: SenderCategory;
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
    redactedBody: redactForClassifier(input.body),
    senderCategory: categorizeSender(input.sender),
  };
}
