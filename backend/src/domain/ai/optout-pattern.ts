/**
 * Sender AI opt-out pattern validation, normalisation, and matching
 * (STH-29 / STH-111).
 *
 * No user-supplied regex. Exact match on the normalised sender (E.164 for
 * phones, case-insensitive for alphanumeric), optionally with a trailing `*`
 * for prefix match. Pattern and live sender share one normaliser.
 */

import { containsNul, looksLikePhoneNumber } from "../message/normalise.js";
import type { FormatPhoneSender } from "../message/types.js";
import { AiOptoutError } from "./errors.js";

/** Max stored opt-outs per owner (plain validation cap, not a rate limit). */
export const MAX_AI_OPTOUTS_PER_OWNER = 100;

/** Max length of the pattern string including optional trailing `*`. */
export const MAX_AI_OPTOUT_PATTERN_LEN = 65;

/** Default region for local phone numbers (IL → 05x matches +972…). */
export const AI_OPTOUT_DEFAULT_PHONE_REGION = "IL";

/**
 * Pattern body after Unicode cleanup: letters (incl. Hebrew), digits, and a
 * small set of punctuation. No bidi/zero-width (stripped earlier).
 */
const PATTERN_BODY_RE = /^[\p{L}\p{N}+._\- ()]+$/u;

/** Bidi / RTL / zero-width / BOM format characters stripped before match. */
const FORMAT_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export type ParsedAiOptoutPattern = {
  /** Owner-entered pattern (trimmed); stored as `sender_pattern`. */
  pattern: string;
  /** Match key; stored as `normalized_pattern`. Trailing `*` preserved. */
  normalized: string;
  prefix: boolean;
};

export type SenderCategory = "shortcode" | "alphanumeric" | "phone";

/**
 * Shared Unicode cleanup for patterns and live senders (STH-111):
 * NFKC → strip bidi/RTL/ZW → collapse whitespace → trim.
 */
export function sanitizeSenderText(raw: string): string {
  const nfkc = raw.normalize("NFKC");
  const stripped = nfkc.replace(FORMAT_CHARS_RE, "");
  return stripped.replace(/\s+/g, " ").trim();
}

/**
 * Categorise a stored/normalised sender for classifier metadata.
 * Never returns the raw sender.
 */
export function categorizeSender(sender: string): SenderCategory {
  const trimmed = sanitizeSenderText(sender);
  if (looksLikePhoneNumber(trimmed) || /^\+\d{6,15}$/.test(trimmed)) {
    return "phone";
  }
  const digits = trimmed.replace(/[\s().-]/g, "");
  if (/^\d{3,6}$/.test(digits) && trimmed.length <= 6) {
    return "shortcode";
  }
  return "alphanumeric";
}

function digitsAndPlus(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    const code = value.charCodeAt(i);
    if (ch === "+" || (code >= 48 && code <= 57)) out += ch;
  }
  return out;
}

/**
 * Digit-led or `+`-led strings are phone-shaped for opt-out purposes,
 * including short local prefixes like `050` (STH-111).
 */
export function isPhoneShaped(value: string): boolean {
  const compact = digitsAndPlus(value.replace(/[\s().-]/g, ""));
  if (compact.startsWith("+")) return compact.length >= 2 && /^\+\d+$/.test(compact);
  return /^\d{2,}$/.test(compact);
}

/**
 * Normalise a phone-shaped string toward E.164 for the given region.
 * IL local `0…` → `+972…` when libphonenumber cannot parse a short prefix.
 */
export function normalizePhoneShaped(
  raw: string,
  defaultRegion: string,
  formatPhone: FormatPhoneSender,
): string {
  const cleaned = sanitizeSenderText(raw);
  const formatted = formatPhone(cleaned, defaultRegion);
  if (formatted) return formatted;

  const compact = digitsAndPlus(cleaned.replace(/[\s().-]/g, ""));
  if (compact.startsWith("+")) return compact;

  if (defaultRegion === "IL" && compact.startsWith("0") && compact.length >= 2) {
    return `+972${compact.slice(1)}`;
  }

  // Last resort: try formatting the digit string alone.
  const retry = formatPhone(compact, defaultRegion);
  if (retry) return retry;
  return compact;
}

function normalizeAlphanumeric(value: string): string {
  return sanitizeSenderText(value).toLowerCase();
}

/**
 * One normaliser for patterns and live senders (STH-111).
 */
export function normalizeForOptoutMatch(
  raw: string,
  defaultRegion: string,
  formatPhone: FormatPhoneSender,
): string {
  const cleaned = sanitizeSenderText(raw);
  if (cleaned.length === 0) return "";
  if (isPhoneShaped(cleaned) || looksLikePhoneNumber(cleaned)) {
    return normalizePhoneShaped(cleaned, defaultRegion, formatPhone);
  }
  return normalizeAlphanumeric(cleaned);
}

/**
 * Validate and normalise an owner-supplied opt-out pattern.
 * Throws `AiOptoutError` with `errors: [{ path: "pattern", … }]`.
 */
export function parseAiOptoutPattern(
  raw: unknown,
  defaultRegion: string,
  formatPhone: FormatPhoneSender,
): ParsedAiOptoutPattern {
  if (typeof raw !== "string") {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern must be a string" }],
    });
  }
  if (containsNul(raw)) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern must not contain NUL" }],
    });
  }

  const display = sanitizeSenderText(raw);
  if (display.length === 0) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern is required" }],
    });
  }
  if (display.length > MAX_AI_OPTOUT_PATTERN_LEN) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [
        {
          path: "pattern",
          message: `pattern must be at most ${MAX_AI_OPTOUT_PATTERN_LEN} characters`,
        },
      ],
    });
  }

  const prefix = display.endsWith("*");
  const body = prefix ? display.slice(0, -1).trimEnd() : display;
  if (body.length === 0) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern must not be only '*'" }],
    });
  }
  if (!PATTERN_BODY_RE.test(body)) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [
        {
          path: "pattern",
          message:
            "pattern may contain letters (including Hebrew), digits, +, ., _, -, spaces, parentheses, and an optional trailing *",
        },
      ],
    });
  }

  // Digit-led / + prefixes (e.g. `050*`) use the phone normaliser (STH-111).
  const normalizedBody = normalizeForOptoutMatch(body, defaultRegion, formatPhone);
  if (normalizedBody.length === 0) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern is invalid" }],
    });
  }

  return {
    pattern: display,
    normalized: prefix ? `${normalizedBody}*` : normalizedBody,
    prefix,
  };
}

/**
 * Normalise a live message sender with the same pipeline as patterns.
 */
export function normalizeSenderForOptoutMatch(
  sender: string,
  defaultRegion: string,
  formatPhone: FormatPhoneSender,
): string {
  return normalizeForOptoutMatch(sender, defaultRegion, formatPhone);
}

/**
 * True when `normalizedSender` matches a stored normalised opt-out pattern.
 */
export function senderMatchesOptout(normalizedSender: string, normalizedPattern: string): boolean {
  if (normalizedPattern.endsWith("*")) {
    const prefix = normalizedPattern.slice(0, -1);
    if (prefix.length === 0) return false;
    if (prefix.startsWith("+") || /^\d/.test(prefix)) {
      return normalizedSender.startsWith(prefix);
    }
    return normalizedSender.startsWith(prefix);
  }
  return normalizedSender === normalizedPattern;
}

export function anyOptoutMatches(
  normalizedSender: string,
  patterns: ReadonlyArray<{ normalized: string }>,
): boolean {
  for (const p of patterns) {
    if (senderMatchesOptout(normalizedSender, p.normalized)) return true;
  }
  return false;
}
