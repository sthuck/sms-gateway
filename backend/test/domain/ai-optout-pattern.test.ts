import { describe, expect, it } from "vitest";
import {
  AiOptoutError,
  MAX_AI_OPTOUTS_PER_OWNER,
  categorizeSender,
  parseAiOptoutPattern,
  senderMatchesOptout,
} from "../../src/domain/ai/index.js";
import type { FormatPhoneSender } from "../../src/domain/message/types.js";

const formatPhone: FormatPhoneSender = (raw, region) => {
  const digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("+") && digits.length >= 8) return digits;
  if (region === "US" && /^\d{10}$/.test(digits)) return `+1${digits}`;
  return null;
};

describe("parseAiOptoutPattern", () => {
  it("normalises phones to E.164 and alnum to lowercase", () => {
    expect(parseAiOptoutPattern("+1 (555) 123-4567", "US", formatPhone)).toEqual({
      pattern: "+1 (555) 123-4567",
      normalized: "+15551234567",
      prefix: false,
    });
    expect(parseAiOptoutPattern("BankOfAmerica", "US", formatPhone)).toEqual({
      pattern: "BankOfAmerica",
      normalized: "bankofamerica",
      prefix: false,
    });
  });

  it("supports trailing * prefix patterns", () => {
    const parsed = parseAiOptoutPattern("Bank*", "US", formatPhone);
    expect(parsed.normalized).toBe("bank*");
    expect(parsed.prefix).toBe(true);
  });

  it("rejects empty, lone *, bad chars, and overlong patterns", () => {
    expect(() => parseAiOptoutPattern("", "US", formatPhone)).toThrow(AiOptoutError);
    expect(() => parseAiOptoutPattern("*", "US", formatPhone)).toThrow(AiOptoutError);
    expect(() => parseAiOptoutPattern("bad!", "US", formatPhone)).toThrow(AiOptoutError);
    expect(() => parseAiOptoutPattern("x".repeat(66), "US", formatPhone)).toThrow(AiOptoutError);
  });
});

describe("senderMatchesOptout", () => {
  it("exact and prefix matches", () => {
    expect(senderMatchesOptout("bankofamerica", "bankofamerica")).toBe(true);
    expect(senderMatchesOptout("BankOfAmerica", "bankofamerica")).toBe(true);
    expect(senderMatchesOptout("bankofamerica", "bank*")).toBe(true);
    expect(senderMatchesOptout("+15551234567", "+1555*")).toBe(true);
    expect(senderMatchesOptout("+15559999999", "+15551234567")).toBe(false);
  });
});

describe("categorizeSender", () => {
  it("classifies phone, shortcode, alphanumeric", () => {
    expect(categorizeSender("+15551234567")).toBe("phone");
    expect(categorizeSender("12345")).toBe("shortcode");
    expect(categorizeSender("Chase")).toBe("alphanumeric");
  });
});

describe("MAX_AI_OPTOUTS_PER_OWNER", () => {
  it("is a sane validation cap", () => {
    expect(MAX_AI_OPTOUTS_PER_OWNER).toBe(100);
  });
});
