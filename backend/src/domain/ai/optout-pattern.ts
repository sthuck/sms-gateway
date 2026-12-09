/**
 * Sender AI opt-out pattern validation, normalisation, and matching (STH-29).
 *
 * No user-supplied regex. Exact match on the normalised sender (E.164 for
 * phones, case-insensitive for alphanumeric), optionally with a trailing `*`
 * for prefix match.
 */

import { containsNul, looksLikePhoneNumber } from "../message/normalise.js";
import type { FormatPhoneSender } from "../message/types.js";
import { AiOptoutError } from "./errors.js";

/** Max stored opt-outs per owner (plain validation cap, not a rate limit). */
export const MAX_AI_OPTOUTS_PER_OWNER = 100;

/** Max length of the pattern string including optional trailing `*`. */
export const MAX_AI_OPTOUT_PATTERN_LEN = 65;

/** Allowed characters in the pattern body (before optional trailing `*`). */
const PATTERN_BODY_RE = /^[A-Za-z0-9+._\-\s()]+$/;

export type ParsedAiOptoutPattern = {
  /** Owner-entered pattern (trimmed); stored as `sender_pattern`. */
  pattern: string;
  /** Match key; stored as `normalized_pattern`. Trailing `*` preserved. */
  normalized: string;
  prefix: boolean;
};

export type SenderCategory = "shortcode" | "alphanumeric" | "phone";

/**
 * Categorise a stored/normalised sender for classifier metadata.
 * Never returns the raw sender.
 */
export function categorizeSender(sender: string): SenderCategory {
  const trimmed = sender.trim();
  if (looksLikePhoneNumber(trimmed) || /^\+\d{6,15}$/.test(trimmed)) {
    return "phone";
  }
  const digits = trimmed.replace(/[\s().-]/g, "");
  if (/^\d{3,6}$/.test(digits) && trimmed.length <= 6) {
    return "shortcode";
  }
  return "alphanumeric";
}

function normalizeAlphanumeric(value: string): string {
  return value.trim().toLowerCase();
}

function normalizePhoneOrAlnum(
  raw: string,
  defaultRegion: string,
  formatPhone: FormatPhoneSender,
): string {
  const trimmed = raw.trim();
  if (!looksLikePhoneNumber(trimmed)) {
    return normalizeAlphanumeric(trimmed);
  }
  const formatted = formatPhone(trimmed, defaultRegion);
  if (formatted) return formatted;
  // Keep digit/`+` form lower-stable for prefix matching when parse fails.
  const compact = trimmed.replace(/[\s().-]/g, "");
  return compact.startsWith("+") ? compact : normalizeAlphanumeric(trimmed);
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
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern is required" }],
    });
  }
  if (trimmed.length > MAX_AI_OPTOUT_PATTERN_LEN) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [
        {
          path: "pattern",
          message: `pattern must be at most ${MAX_AI_OPTOUT_PATTERN_LEN} characters`,
        },
      ],
    });
  }

  const prefix = trimmed.endsWith("*");
  const body = prefix ? trimmed.slice(0, -1).trimEnd() : trimmed;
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
            "pattern may contain letters, digits, +, ., _, -, spaces, parentheses, and an optional trailing *",
        },
      ],
    });
  }

  // Phone prefix patterns: keep leading + / digits; do not require a full E.164 parse.
  let normalizedBody: string;
  if (prefix && looksLikePhoneNumber(body)) {
    const compact = body.replace(/[\s().-]/g, "");
    normalizedBody = compact.startsWith("+")
      ? compact
      : (formatPhone(body, defaultRegion) ?? compact);
  } else {
    normalizedBody = normalizePhoneOrAlnum(body, defaultRegion, formatPhone);
  }

  if (normalizedBody.length === 0) {
    throw new AiOptoutError("invalid_request", 400, "Invalid pattern", {
      errors: [{ path: "pattern", message: "pattern is invalid" }],
    });
  }

  return {
    pattern: trimmed,
    normalized: prefix ? `${normalizedBody}*` : normalizedBody,
    prefix,
  };
}

/**
 * Normalise a live message sender the same way ingest does for phones /
 * alphanumeric, for opt-out matching.
 */
export function normalizeSenderForOptoutMatch(
  sender: string,
  defaultRegion: string,
  formatPhone: FormatPhoneSender,
): string {
  return normalizePhoneOrAlnum(sender, defaultRegion, formatPhone);
}

/**
 * True when `normalizedSender` matches a stored normalised opt-out pattern.
 */
export function senderMatchesOptout(normalizedSender: string, normalizedPattern: string): boolean {
  if (normalizedPattern.endsWith("*")) {
    const prefix = normalizedPattern.slice(0, -1);
    if (prefix.length === 0) return false;
    // Phone prefixes stay case-sensitive (`+`); alphanumeric already lowercased.
    if (prefix.startsWith("+") || /^\d/.test(prefix)) {
      return normalizedSender.startsWith(prefix);
    }
    return normalizedSender.toLowerCase().startsWith(prefix.toLowerCase());
  }
  if (normalizedPattern.startsWith("+") || looksLikePhoneNumber(normalizedPattern)) {
    return normalizedSender === normalizedPattern;
  }
  return normalizedSender.toLowerCase() === normalizedPattern.toLowerCase();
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
