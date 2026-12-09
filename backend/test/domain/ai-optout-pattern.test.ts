import { describe, expect, it } from "vitest";
import {
  AI_OPTOUT_DEFAULT_PHONE_REGION,
  AiOptoutError,
  MAX_AI_OPTOUTS_PER_OWNER,
  categorizeSender,
  normalizeForOptoutMatch,
  parseAiOptoutPattern,
  sanitizeSenderText,
  senderMatchesOptout,
} from "../../src/domain/ai/index.js";
import type { FormatPhoneSender } from "../../src/domain/message/types.js";

const formatPhone: FormatPhoneSender = (raw, region) => {
  const digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("+") && digits.length >= 8) return digits;
  if (region === "US" && /^\d{10}$/.test(digits)) return `+1${digits}`;
  if (region === "IL") {
    if (/^0\d{8,9}$/.test(digits)) return `+972${digits.slice(1)}`;
    if (/^972\d{8,9}$/.test(digits)) return `+${digits}`;
  }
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

  it("normalises IL local phones and short digit prefixes (STH-111)", () => {
    expect(AI_OPTOUT_DEFAULT_PHONE_REGION).toBe("IL");
    const full = parseAiOptoutPattern("050-123-4567", "IL", formatPhone);
    expect(full.normalized).toBe("+972501234567");

    const prefix = parseAiOptoutPattern("050*", "IL", formatPhone);
    expect(prefix.normalized).toBe("+97250*");
    expect(prefix.prefix).toBe(true);

    const live = normalizeForOptoutMatch("0501234567", "IL", formatPhone);
    expect(live).toBe("+972501234567");
    expect(senderMatchesOptout(live, prefix.normalized)).toBe(true);
  });

  it("allows Hebrew alphanumeric senders", () => {
    const parsed = parseAiOptoutPattern("בנק*", "IL", formatPhone);
    expect(parsed.normalized).toBe("בנק*");
    expect(senderMatchesOptout("בנק הפועלים", parsed.normalized)).toBe(true);
  });

  it("strips bidi/ZW and collapses whitespace via shared normaliser (STH-111)", () => {
    const dirty = "Ba\u200Bnk\u200F  Of\u202AAmerica";
    expect(sanitizeSenderText(dirty)).toBe("Bank OfAmerica");
    const pattern = parseAiOptoutPattern("Bank*", "IL", formatPhone);
    const live = normalizeForOptoutMatch(dirty, "IL", formatPhone);
    expect(senderMatchesOptout(live, pattern.normalized)).toBe(true);
  });

  it("rejects empty, lone *, bad chars, and overlong patterns", () => {
    expect(() => parseAiOptoutPattern("", "US", formatPhone)).toThrow(AiOptoutError);
    expect(() => parseAiOptoutPattern("*", "US", formatPhone)).toThrow(AiOptoutError);
    expect(() => parseAiOptoutPattern("bad!", "US", formatPhone)).toThrow(AiOptoutError);
    expect(() => parseAiOptoutPattern("x".repeat(66), "US", formatPhone)).toThrow(AiOptoutError);
  });

  it("accepts pattern length exactly 65 (max boundary)", () => {
    const body = "a".repeat(64);
    const parsed = parseAiOptoutPattern(`${body}*`, "US", formatPhone);
    expect(parsed.pattern.length).toBe(65);
    expect(parsed.prefix).toBe(true);
  });
});

describe("senderMatchesOptout", () => {
  it("exact and prefix matches", () => {
    expect(senderMatchesOptout("bankofamerica", "bankofamerica")).toBe(true);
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
