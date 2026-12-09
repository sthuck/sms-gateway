import { describe, expect, it } from "vitest";
import { toPreparedForAi } from "../../src/domain/ai/prepare.js";
import {
  DefaultRuleEvaluator,
  NoopAiEvaluator,
  evaluateStreamPipeline,
  type AiEvaluator,
  type MessageView,
  type StreamEvalTarget,
  type StreamRule,
} from "../../src/domain/stream/index.js";
import { compileSafeRegex } from "../../src/adapters/re2/index.js";

const DEVICE = "11111111-1111-4111-8111-111111111111";

function msg(overrides: Partial<MessageView> = {}): MessageView {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    sender: "+15551212",
    body: "Your OTP is 123456",
    deviceId: DEVICE,
    simSlot: 0,
    ...overrides,
  };
}

function stream(overrides: Partial<StreamEvalTarget> = {}): StreamEvalTarget {
  return {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    mode: "rules",
    rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
    aiPrompt: null,
    version: 3,
    ...overrides,
  };
}

function prepared() {
  return toPreparedForAi({
    redactedBody: "Your OTP is [OTP]",
    senderCategory: "phone",
  });
}

describe("stream evaluation pipeline (STH-24)", () => {
  const rules = new DefaultRuleEvaluator(compileSafeRegex);
  const ai = new NoopAiEvaluator();

  it("rules mode matches and records stream_version", async () => {
    const outcome = await evaluateStreamPipeline(
      stream({ version: 7 }),
      msg(),
      rules,
      ai,
      prepared(),
    );
    expect(outcome).toEqual({
      kind: "match",
      match: {
        streamId: stream().id,
        streamVersion: 7,
        matchedBy: "rule",
        confidence: null,
      },
    });
  });

  it("rules mode no-match does not call AI", async () => {
    let aiCalls = 0;
    const countingAi: AiEvaluator = {
      async evaluate() {
        aiCalls += 1;
        return { matched: true, confidence: 0.9 };
      },
    };
    const outcome = await evaluateStreamPipeline(
      stream({ rulesJson: [{ type: "sender_equals", value: "nope" }] }),
      msg(),
      rules,
      countingAi,
      prepared(),
    );
    expect(outcome.kind).toBe("no_match");
    expect(aiCalls).toBe(0);
  });

  it("ai mode skips rules stage and uses AI even with empty rules", async () => {
    let aiCalls = 0;
    const countingAi: AiEvaluator = {
      async evaluate(input) {
        aiCalls += 1;
        expect(input.prepared.redactedBody).toContain("[OTP]");
        expect(input.prepared.senderCategory).toBe("phone");
        return { matched: true, confidence: 0.5 };
      },
    };
    const outcome = await evaluateStreamPipeline(
      stream({ mode: "ai", rulesJson: [], aiPrompt: "banks", version: 2 }),
      msg(),
      rules,
      countingAi,
      prepared(),
    );
    expect(aiCalls).toBe(1);
    expect(outcome).toEqual({
      kind: "match",
      match: {
        streamId: stream().id,
        streamVersion: 2,
        matchedBy: "ai",
        confidence: 0.5,
      },
    });
  });

  it("ai mode with null prepared (opt-out) never calls AI", async () => {
    let aiCalls = 0;
    const countingAi: AiEvaluator = {
      async evaluate() {
        aiCalls += 1;
        return { matched: true, confidence: 1 };
      },
    };
    const outcome = await evaluateStreamPipeline(
      stream({ mode: "ai", rulesJson: [] }),
      msg(),
      rules,
      countingAi,
      null,
    );
    expect(aiCalls).toBe(0);
    expect(outcome.kind).toBe("no_match");
  });

  it("ai mode with noop AI never matches even with empty rules", async () => {
    const outcome = await evaluateStreamPipeline(
      stream({ mode: "ai", rulesJson: [] }),
      msg(),
      rules,
      ai,
      prepared(),
    );
    expect(outcome.kind).toBe("no_match");
  });

  it("hybrid matches on rules without calling AI", async () => {
    let aiCalls = 0;
    const countingAi: AiEvaluator = {
      async evaluate() {
        aiCalls += 1;
        return { matched: true, confidence: 1 };
      },
    };
    const outcome = await evaluateStreamPipeline(
      stream({ mode: "hybrid", aiPrompt: "x" }),
      msg(),
      rules,
      countingAi,
      prepared(),
    );
    expect(outcome.kind).toBe("match");
    if (outcome.kind === "match") {
      expect(outcome.match.matchedBy).toBe("rule");
    }
    expect(aiCalls).toBe(0);
  });

  it("hybrid falls through to AI when rules miss", async () => {
    let aiCalls = 0;
    const countingAi: AiEvaluator = {
      async evaluate() {
        aiCalls += 1;
        return { matched: false, confidence: null };
      },
    };
    const outcome = await evaluateStreamPipeline(
      stream({
        mode: "hybrid",
        rulesJson: [{ type: "sender_equals", value: "Bank" }],
        aiPrompt: "banks",
      }),
      msg(),
      rules,
      countingAi,
      prepared(),
    );
    expect(aiCalls).toBe(1);
    expect(outcome.kind).toBe("no_match");
  });

  it("DefaultRuleEvaluator fails closed on unknown rule type", () => {
    const bad = [{ type: "future_quantum_rule", value: "x" }] as unknown as StreamRule[];
    expect(rules.evaluate(bad, msg())).toEqual({ matched: false, matchedRule: null });
  });

  it("DefaultRuleEvaluator fails closed when prepareRules throws", () => {
    const throwing: typeof compileSafeRegex = () => {
      throw new Error("boom");
    };
    const evalr = new DefaultRuleEvaluator(throwing);
    expect(evalr.evaluate([{ type: "body_regex", pattern: "OTP" }], msg())).toEqual({
      matched: false,
      matchedRule: null,
    });
  });

  it("pipeline returns error outcome when AI evaluator throws", async () => {
    const throwingAi: AiEvaluator = {
      async evaluate() {
        throw new Error("provider down");
      },
    };
    const outcome = await evaluateStreamPipeline(
      stream({ mode: "ai", rulesJson: [] }),
      msg(),
      rules,
      throwingAi,
      prepared(),
    );
    expect(outcome).toEqual({ kind: "error", reason: "evaluator_failed" });
  });
});
