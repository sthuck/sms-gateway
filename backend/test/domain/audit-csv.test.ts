import { describe, expect, it } from "vitest";
import {
  auditCsvHeader,
  auditEntryToCsvRow,
  escapeCsvCell,
  neutralizeCsvFormula,
} from "../../src/domain/audit/index.js";

describe("audit CSV formula neutralization (STH-30)", () => {
  it("prefixes formula-leading cells with a single quote", () => {
    for (const lead of ["=", "+", "-", "@", "\t", "\r"]) {
      expect(neutralizeCsvFormula(`${lead}CMD`)).toBe(`'${lead}CMD`);
    }
    expect(neutralizeCsvFormula("safe")).toBe("safe");
    expect(neutralizeCsvFormula("")).toBe("");
  });

  it("escapes quotes/commas/newlines after neutralization", () => {
    expect(escapeCsvCell('=1+1,"x"')).toBe(`"'=1+1,""x"""`);
  });

  it("emits a stable header and row order", () => {
    expect(auditCsvHeader()).toBe(
      "id,occurred_at,actor_type,actor_id,action,stream_id,message_count,target_type,target_id,ip,user_agent,metadata",
    );
    const row = auditEntryToCsvRow({
      id: "11111111-1111-4111-8111-111111111111",
      occurredAt: new Date("2026-01-02T03:04:05.000Z"),
      actorType: "pat",
      actorId: "22222222-2222-4222-8222-222222222222",
      action: "message.read",
      streamId: null,
      messageCount: 3,
      targetType: "owner_access_token",
      targetId: "22222222-2222-4222-8222-222222222222",
      ip: "203.0.113.9",
      userAgent: "=Evil",
      metadata: { n: 1 },
    });
    expect(row.split(",")[10]).toBe("'=Evil");
  });
});
