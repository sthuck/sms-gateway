import { describe, expect, it } from "vitest";
import {
  REDACT_PLACEHOLDERS,
  ibanValid,
  luhnValid,
  redactForClassifier,
} from "../../src/domain/ai/index.js";
import { REDACTION_CORPUS, type CorpusSample } from "./ai-redact-corpus.js";

function assertPositive(sample: CorpusSample): boolean {
  const out = redactForClassifier(sample.text);
  if (!sample.expect || sample.expect.length === 0) return false;
  return sample.expect.every((p) => out.includes(p));
}

describe("redactForClassifier", () => {
  it("masks OTP near English keywords", () => {
    expect(redactForClassifier("Your OTP is 123456")).toContain(REDACT_PLACEHOLDERS.otp);
    expect(redactForClassifier("Your OTP is 123456")).not.toContain("123456");
  });

  it("masks OTP near Hebrew keywords", () => {
    const out = redactForClassifier("קוד האימות שלך הוא 582913");
    expect(out).toContain(REDACT_PLACEHOLDERS.otp);
    expect(out).not.toContain("582913");
  });

  it("masks Luhn-valid cards with spaces/dashes", () => {
    expect(redactForClassifier("card 4111 1111 1111 1111")).toContain(REDACT_PLACEHOLDERS.card);
    expect(redactForClassifier("card 4111-1111-1111-1111")).toContain(REDACT_PLACEHOLDERS.card);
    expect(redactForClassifier("card 4111111111111111")).not.toContain("4111111111111111");
  });

  it("masks valid IBANs including IL", () => {
    expect(ibanValid("IL030108000000009999999")).toBe(true);
    expect(redactForClassifier("pay IL030108000000009999999")).toContain(REDACT_PLACEHOLDERS.iban);
    expect(redactForClassifier("Transfer to IL030108000000009999999 completed")).toContain(
      REDACT_PLACEHOLDERS.iban,
    );
  });

  it("masks emails and long digit runs", () => {
    expect(redactForClassifier("mail a@b.co")).toContain(REDACT_PLACEHOLDERS.email);
    expect(redactForClassifier("ref 12345678901")).toContain(REDACT_PLACEHOLDERS.number);
  });

  it("is deterministic", () => {
    const text = "OTP 424242 and card 4111111111111111";
    expect(redactForClassifier(text)).toBe(redactForClassifier(text));
  });

  it("handles long adversarial input in linear time (no ReDoS)", () => {
    const evil = `${"a".repeat(50_000)}@${"b".repeat(50_000)}.com code ${"1".repeat(8)}`;
    const started = Date.now();
    const out = redactForClassifier(evil);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(2_000);
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
  });

  it("luhnValid rejects non-cards", () => {
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("4111111111111112")).toBe(false);
    expect(luhnValid("1234")).toBe(false);
  });
});

describe("redaction corpus (STH-29)", () => {
  it("has at least 100 synthetic samples", () => {
    expect(REDACTION_CORPUS.length).toBeGreaterThanOrEqual(100);
  });

  it("achieves >=99% recall for OTP and card positives", () => {
    const otpSamples = REDACTION_CORPUS.filter((s) => s.kind === "otp");
    const cardSamples = REDACTION_CORPUS.filter((s) => s.kind === "card");
    expect(otpSamples.length).toBeGreaterThan(40);
    expect(cardSamples.length).toBeGreaterThan(20);

    const otpHits = otpSamples.filter(assertPositive).length;
    const cardHits = cardSamples.filter(assertPositive).length;
    const otpRecall = otpHits / otpSamples.length;
    const cardRecall = cardHits / cardSamples.length;

    // Surfaced in PR body as precision/recall notes.
    console.log(
      JSON.stringify({
        corpusSize: REDACTION_CORPUS.length,
        otp: { n: otpSamples.length, hits: otpHits, recall: otpRecall },
        card: { n: cardSamples.length, hits: cardHits, recall: cardRecall },
      }),
    );

    expect(otpRecall).toBeGreaterThanOrEqual(0.99);
    expect(cardRecall).toBeGreaterThanOrEqual(0.99);
  });

  it("reports per-class recall and a precision proxy (PR metrics)", () => {
    const classes = ["otp", "card", "iban", "email", "number"] as const;
    const report: Record<string, { n: number; hits: number; recall: number }> = {};
    for (const kind of classes) {
      const samples = REDACTION_CORPUS.filter((s) => s.kind === kind);
      const hits = samples.filter(assertPositive).length;
      report[kind] = {
        n: samples.length,
        hits,
        recall: samples.length === 0 ? 1 : hits / samples.length,
      };
    }

    // Precision proxy over labelled positives: required placeholder present.
    let truePos = 0;
    let falseNeg = 0;
    for (const sample of REDACTION_CORPUS) {
      if (!sample.expect) continue;
      const out = redactForClassifier(sample.text);
      const ok = sample.expect.every((p) => out.includes(p));
      if (ok) truePos += 1;
      else falseNeg += 1;
    }
    const precisionProxy = truePos / (truePos + falseNeg);

    // Negatives that accidentally gained a sensitive placeholder.
    const negatives = REDACTION_CORPUS.filter((s) => s.kind.startsWith("negative_"));
    let negFalsePos = 0;
    for (const sample of negatives) {
      const out = redactForClassifier(sample.text);
      if (
        out.includes("[OTP]") ||
        out.includes("[CARD]") ||
        out.includes("[IBAN]") ||
        out.includes("[EMAIL]")
      ) {
        negFalsePos += 1;
      }
    }
    const negPrecision =
      negatives.length === 0 ? 1 : (negatives.length - negFalsePos) / negatives.length;

    console.log(
      JSON.stringify({
        classRecall: report,
        positivePrecisionProxy: precisionProxy,
        truePos,
        falseNeg,
        negativeCleanRate: negPrecision,
        negFalsePos,
      }),
    );

    expect(report.otp?.recall ?? 0).toBeGreaterThanOrEqual(0.99);
    expect(report.card?.recall ?? 0).toBeGreaterThanOrEqual(0.99);
    expect(report.iban?.recall ?? 0).toBeGreaterThanOrEqual(0.99);
    expect(report.email?.recall ?? 0).toBeGreaterThanOrEqual(0.99);
  });

  it("keeps negative sample anchors where expected", () => {
    for (const sample of REDACTION_CORPUS) {
      if (!sample.keep) continue;
      const out = redactForClassifier(sample.text);
      for (const k of sample.keep) {
        expect(out, sample.id).toContain(k);
      }
    }
  });
});
