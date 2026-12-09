import { describe, expect, it } from "vitest";
import {
  PrepareForClassifier,
  RunClassifierGated,
} from "../../src/application/use-cases/prepare-for-classifier.js";
import type { ClassifierClient } from "../../src/ports/outbound/classifier-client.js";
import type {
  DeleteSenderAiOptoutAudit,
  InsertSenderAiOptoutInput,
  InsertSenderAiOptoutResult,
  SenderAiOptoutRepository,
} from "../../src/ports/outbound/sender-ai-optout-repository.js";
import type { SenderAiOptout } from "../../src/domain/ai/types.js";
import type { FormatPhoneSender } from "../../src/domain/message/types.js";
import { MAX_AI_OPTOUTS_PER_OWNER } from "../../src/domain/ai/index.js";

const formatPhone: FormatPhoneSender = (raw) => {
  const digits = raw.replace(/[^\d+]/g, "");
  return digits.startsWith("+") ? digits : null;
};

class MemoryOptouts implements SenderAiOptoutRepository {
  rows: SenderAiOptout[] = [];

  async insert(input: InsertSenderAiOptoutInput): Promise<InsertSenderAiOptoutResult> {
    if (this.rows.length >= MAX_AI_OPTOUTS_PER_OWNER) return { outcome: "limit_exceeded" };
    if (this.rows.some((r) => r.normalized === input.normalized)) return { outcome: "duplicate" };
    const row: SenderAiOptout = {
      id: input.id,
      ownerId: input.ownerId,
      pattern: input.pattern,
      normalized: input.normalized,
      createdAt: new Date(),
    };
    this.rows.push(row);
    return { outcome: "created", optout: row };
  }

  async list(ownerId: string): Promise<SenderAiOptout[]> {
    return this.rows.filter((r) => r.ownerId === ownerId);
  }

  async delete(
    ownerId: string,
    id: string,
    _audit: DeleteSenderAiOptoutAudit,
  ): Promise<"deleted" | "missing"> {
    const idx = this.rows.findIndex((r) => r.ownerId === ownerId && r.id === id);
    if (idx < 0) return "missing";
    this.rows.splice(idx, 1);
    return "deleted";
  }

  async listNormalized(ownerId: string): Promise<Array<{ normalized: string }>> {
    return this.rows
      .filter((r) => r.ownerId === ownerId)
      .map((r) => ({ normalized: r.normalized }));
  }
}

describe("RunClassifierGated (STH-29)", () => {
  it("never calls the classifier for an opted-out sender", async () => {
    const optouts = new MemoryOptouts();
    await optouts.insert({
      id: "o1",
      ownerId: "owner-1",
      pattern: "Bank*",
      normalized: "bank*",
      audit: { actorId: "owner-1" },
    });

    const calls: unknown[] = [];
    const spy: ClassifierClient = {
      async classify(input) {
        calls.push(input);
        return { matched: true, confidence: 1 };
      },
    };

    const prepare = new PrepareForClassifier({
      optouts,
      formatPhone,
      defaultRegion: "US",
    });
    const gated = new RunClassifierGated({ prepare, client: spy });

    const result = await gated.execute({
      ownerId: "owner-1",
      sender: "BankOfAmerica",
      body: "Your OTP is 123456 card 4111111111111111",
      aiPrompt: "classify",
    });

    expect(result.outcome).toBe("skipped");
    expect(calls).toHaveLength(0);
  });

  it("redacts OTP/card before classifier call and before logging", async () => {
    const optouts = new MemoryOptouts();
    const calls: Array<{ redactedBody: string }> = [];
    const logs: Array<{ redactedBody: string }> = [];

    const spy: ClassifierClient = {
      async classify(input) {
        calls.push({ redactedBody: input.redactedBody });
        return { matched: false, confidence: null };
      },
    };

    const prepare = new PrepareForClassifier({
      optouts,
      formatPhone,
      defaultRegion: "US",
    });
    const gated = new RunClassifierGated({
      prepare,
      client: spy,
      logClassifierInput: (info) => {
        logs.push({ redactedBody: info.redactedBody });
      },
    });

    const body = "Your verification code is 482913. Card 4111111111111111 charged.";
    const result = await gated.execute({
      ownerId: "owner-1",
      sender: "Chase",
      body,
      aiPrompt: null,
    });

    expect(result.outcome).toBe("classified");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.redactedBody).not.toContain("482913");
    expect(calls[0]!.redactedBody).not.toContain("4111111111111111");
    expect(calls[0]!.redactedBody).toContain("[OTP]");
    expect(calls[0]!.redactedBody).toContain("[CARD]");

    expect(logs).toHaveLength(1);
    expect(logs[0]!.redactedBody).not.toMatch(/\b482913\b/);
    expect(logs[0]!.redactedBody).not.toContain("4111111111111111");
    // Raw OTP must never appear in classifier-input logs.
    expect(JSON.stringify(logs)).not.toContain("482913");
  });
});
