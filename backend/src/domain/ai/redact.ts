/**
 * Pure SMS body redaction for AI classifier inputs (STH-29).
 *
 * Replaces OTPs, card/PAN numbers, IBANs, long digit runs, and emails with
 * typed placeholders. Deterministic and linear-time (no backtracking traps).
 *
 * STH-72 (shared-message masking) was canceled; this is the single redaction
 * module — extend here rather than adding a second one.
 */

export const REDACT_PLACEHOLDERS = {
  otp: "[OTP]",
  card: "[CARD]",
  iban: "[IBAN]",
  number: "[NUMBER]",
  email: "[EMAIL]",
} as const;

export type RedactPlaceholder = (typeof REDACT_PLACEHOLDERS)[keyof typeof REDACT_PLACEHOLDERS];

/** Max haystack length for redaction; longer input is truncated for scanning then restored. */
export const REDACT_MAX_INPUT_CHARS = 32_768;

const OTP_KEYWORD_RE =
  /(?:\b(?:codes?|otp|otps|pins?|passcodes?|passwords?|verification|verifications|auth(?:entication)?|security|one[\s-]?time|2fa|totp|hotp)\b|קוד(?:\s*אימות)?|סיסמ(?:ה|ת)(?:\s*חד\s*פעמי(?:ת)?)?|אימות|חד\s*פעמי(?:ת)?)/giu;

/** ASCII email local@domain — character-class only, linear. */
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g;

/** Card-like digit groups with spaces or dashes (13–19 digits total). */
const CARD_CANDIDATE_RE = /(?<![A-Za-z0-9])(?:\d[ -]*?){13,19}(?!\d)/g;

const IBAN_START_RE = /[A-Z]{2}[0-9]{2}/gi;

/** 4–8 digit OTP candidate, optional internal single spaces/dashes. */
const OTP_CANDIDATE_RE = /(?<![A-Za-z0-9])\d(?:[\s-]?\d){3,7}(?!\d)/g;

/** Long digit run (9+); phone-like runs are still masked as [NUMBER] for AI. */
const LONG_DIGIT_RE = /(?<![A-Za-z0-9])\d{9,}(?!\d)/g;

const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

type Span = { start: number; end: number; placeholder: RedactPlaceholder };

function digitsOnly(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c >= 48 && c <= 57) out += value[i]!;
  }
  return out;
}

function alnumUpperNoSpace(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === " " || ch === "\t") continue;
    out += ch.toUpperCase();
  }
  return out;
}

/** Luhn check for card PANs. */
export function luhnValid(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Mod-97 IBAN check + known length table (includes IL). */
export function ibanValid(raw: string): boolean {
  const compact = alnumUpperNoSpace(raw);
  if (compact.length < 15 || compact.length > 34) return false;
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(compact)) return false;
  const cc = compact.slice(0, 2);
  const expected = IBAN_LENGTHS[cc];
  if (expected !== undefined && compact.length !== expected) return false;

  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let total = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      total = (total * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const v = code - 55; // A=10
      total = (total * 100 + v) % 97;
    } else {
      return false;
    }
  }
  return total === 1;
}

function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}

function addSpan(spans: Span[], next: Span): void {
  for (const s of spans) {
    if (overlaps(s, next)) return;
  }
  spans.push(next);
}

function collectKeywordWindows(text: string): Array<{ start: number; end: number }> {
  const windows: Array<{ start: number; end: number }> = [];
  OTP_KEYWORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OTP_KEYWORD_RE.exec(text)) !== null) {
    const start = Math.max(0, m.index - 48);
    const end = Math.min(text.length, m.index + m[0]!.length + 48);
    windows.push({ start, end });
    // Avoid zero-length loops on unicode edge cases.
    if (m[0]!.length === 0) OTP_KEYWORD_RE.lastIndex += 1;
  }
  return windows;
}

function inAnyWindow(
  index: number,
  end: number,
  windows: Array<{ start: number; end: number }>,
): boolean {
  for (const w of windows) {
    if (index < w.end && end > w.start) return true;
  }
  return false;
}

/**
 * Linear IBAN scan: country+check start, then alnum with single interior spaces.
 * Stops before a trailing word (space not followed by alnum is not consumed).
 */
function collectIbanSpans(text: string, spans: Span[]): void {
  IBAN_START_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IBAN_START_RE.exec(text)) !== null) {
    const start = m.index;
    if (start > 0 && /[A-Za-z0-9]/.test(text[start - 1]!)) continue;

    let i = start + 4;
    let compact = text.slice(start, start + 4).toUpperCase();
    let end = start + 4;
    while (i < text.length && compact.length < 34) {
      const ch = text[i]!;
      if (ch === " ") {
        const next = text[i + 1];
        if (next && /[A-Za-z0-9]/.test(next)) {
          i += 1;
          continue;
        }
        break;
      }
      if (/[A-Za-z0-9]/.test(ch)) {
        compact += ch.toUpperCase();
        i += 1;
        end = i;
        continue;
      }
      break;
    }

    const cc = compact.slice(0, 2);
    const expected = IBAN_LENGTHS[cc];
    let candidate = compact;
    let candidateEnd = end;
    if (expected !== undefined) {
      if (compact.length < expected) continue;
      if (compact.length > expected) {
        // Walk original text to the end index of `expected` alnum chars.
        let alnum = 0;
        candidateEnd = start;
        for (let j = start; j < end; j += 1) {
          const ch = text[j]!;
          if (/[A-Za-z0-9]/.test(ch)) {
            alnum += 1;
            candidateEnd = j + 1;
            if (alnum === expected) break;
          }
        }
        candidate = compact.slice(0, expected);
      }
    } else if (compact.length < 15) {
      continue;
    }

    if (!ibanValid(candidate)) continue;
    addSpan(spans, {
      start,
      end: candidateEnd,
      placeholder: REDACT_PLACEHOLDERS.iban,
    });
    IBAN_START_RE.lastIndex = candidateEnd;
  }
}

function collectSpans(text: string): Span[] {
  const spans: Span[] = [];

  EMAIL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EMAIL_RE.exec(text)) !== null) {
    addSpan(spans, {
      start: m.index,
      end: m.index + m[0]!.length,
      placeholder: REDACT_PLACEHOLDERS.email,
    });
  }

  collectIbanSpans(text, spans);

  CARD_CANDIDATE_RE.lastIndex = 0;
  while ((m = CARD_CANDIDATE_RE.exec(text)) !== null) {
    const digits = digitsOnly(m[0]!);
    if (luhnValid(digits)) {
      addSpan(spans, {
        start: m.index,
        end: m.index + m[0]!.length,
        placeholder: REDACT_PLACEHOLDERS.card,
      });
    }
  }

  const keywordWindows = collectKeywordWindows(text);
  OTP_CANDIDATE_RE.lastIndex = 0;
  while ((m = OTP_CANDIDATE_RE.exec(text)) !== null) {
    const digits = digitsOnly(m[0]!);
    if (digits.length < 4 || digits.length > 8) continue;
    // Skip card-length leftovers already claimed; OTPs are 4–8 only.
    if (!inAnyWindow(m.index, m.index + m[0]!.length, keywordWindows)) continue;
    addSpan(spans, {
      start: m.index,
      end: m.index + m[0]!.length,
      placeholder: REDACT_PLACEHOLDERS.otp,
    });
  }

  LONG_DIGIT_RE.lastIndex = 0;
  while ((m = LONG_DIGIT_RE.exec(text)) !== null) {
    addSpan(spans, {
      start: m.index,
      end: m.index + m[0]!.length,
      placeholder: REDACT_PLACEHOLDERS.number,
    });
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  return spans;
}

function applySpans(text: string, spans: Span[]): string {
  if (spans.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    out += text.slice(cursor, span.start);
    out += span.placeholder;
    cursor = span.end;
  }
  out += text.slice(cursor);
  return out;
}

/**
 * Redact sensitive tokens from an SMS body for classifier input.
 * Pure and deterministic. Linear-time regexes only.
 */
export function redactForClassifier(body: string): string {
  if (body.length === 0) return body;
  const text = body.length > REDACT_MAX_INPUT_CHARS ? body.slice(0, REDACT_MAX_INPUT_CHARS) : body;
  const redacted = applySpans(text, collectSpans(text));
  if (body.length > REDACT_MAX_INPUT_CHARS) {
    return redacted + body.slice(REDACT_MAX_INPUT_CHARS);
  }
  return redacted;
}
