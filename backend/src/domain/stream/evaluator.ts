/**
 * Pluggable stream evaluators (STH-24 / STH-29).
 * Rules run first; AI is a later stage behind the same pipeline seam.
 */

import type { PreparedForAi } from "../ai/prepare.js";
import {
  evaluatePrepared,
  prepareRules,
  type MessageView,
  type RuleEvalResult,
} from "./evaluate-rules.js";
import type { CompileSafeRegex } from "./regex.js";
import type { StreamMode, StreamRule } from "./types.js";

export type RuleEvaluator = {
  evaluate(rules: StreamRule[], message: MessageView): RuleEvalResult;
};

/**
 * Placeholder for Phase 5. Implementations must never log message bodies
 * or sender numbers — only `PreparedForAi` (redacted body + sender category).
 */
export type AiEvalResult = {
  matched: boolean;
  confidence: number | null;
};

export type AiEvaluator = {
  evaluate(input: { aiPrompt: string | null; prepared: PreparedForAi }): Promise<AiEvalResult>;
};

export type StreamEvalTarget = {
  id: string;
  mode: StreamMode;
  rulesJson: StreamRule[];
  aiPrompt: string | null;
  version: number;
};

export type StreamEvalMatch = {
  streamId: string;
  streamVersion: number;
  matchedBy: "rule" | "ai";
  confidence: number | null;
};

export type StreamEvalOutcome =
  | { kind: "match"; match: StreamEvalMatch }
  | { kind: "no_match" }
  | { kind: "error"; reason: string };

/**
 * Pure rules evaluator. Compile failures and unexpected errors fail closed
 * (no match) so one bad stream cannot poison classification of others.
 */
export class DefaultRuleEvaluator implements RuleEvaluator {
  constructor(private readonly compile: CompileSafeRegex) {}

  evaluate(rules: StreamRule[], message: MessageView): RuleEvalResult {
    try {
      return evaluatePrepared(prepareRules(rules, this.compile), message);
    } catch {
      return { matched: false, matchedRule: null };
    }
  }
}

/** Phase 5 placeholder — never matches. */
export class NoopAiEvaluator implements AiEvaluator {
  async evaluate(_input: {
    aiPrompt: string | null;
    prepared: PreparedForAi;
  }): Promise<AiEvalResult> {
    return { matched: false, confidence: null };
  }
}

/**
 * Pipeline: rules first (for `rules` / `hybrid`), then AI candidates
 * (for `ai` / unmatched `hybrid`). `mode: "ai"` skips the rules stage.
 * Empty `rules_json` matches nothing at the rules stage (STH-104).
 *
 * `preparedForAi` is null when the sender is opted out — the AI stage is
 * skipped so the evaluator never sees raw text (STH-29).
 */
export async function evaluateStreamPipeline(
  stream: StreamEvalTarget,
  message: MessageView,
  ruleEvaluator: RuleEvaluator,
  aiEvaluator: AiEvaluator,
  preparedForAi: PreparedForAi | null,
): Promise<StreamEvalOutcome> {
  try {
    if (stream.mode === "rules" || stream.mode === "hybrid") {
      const ruleResult = ruleEvaluator.evaluate(stream.rulesJson, message);
      if (ruleResult.matched) {
        return {
          kind: "match",
          match: {
            streamId: stream.id,
            streamVersion: stream.version,
            matchedBy: "rule",
            confidence: null,
          },
        };
      }
      if (stream.mode === "rules") {
        return { kind: "no_match" };
      }
    }

    if (stream.mode === "ai" || stream.mode === "hybrid") {
      if (!preparedForAi) {
        return { kind: "no_match" };
      }
      const aiResult = await aiEvaluator.evaluate({
        aiPrompt: stream.aiPrompt,
        prepared: preparedForAi,
      });
      if (aiResult.matched) {
        return {
          kind: "match",
          match: {
            streamId: stream.id,
            streamVersion: stream.version,
            matchedBy: "ai",
            confidence: aiResult.confidence,
          },
        };
      }
    }

    return { kind: "no_match" };
  } catch {
    return { kind: "error", reason: "evaluator_failed" };
  }
}
