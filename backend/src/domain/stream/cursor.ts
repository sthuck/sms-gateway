/**
 * Opaque cursors for stream message listing.
 *
 * - Browse (`order=received_at`, default): `(received_at µs, id)` DESC keyset.
 * - Resume (`order=sequence`): exclusive lower bound on `membership_seq` ASC.
 *
 * Shapes differ on purpose so a cursor from one mode fails decode in the other
 * (HTTP 400), never silently seeks the wrong index.
 */

import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetCursor,
  type KeysetCursorParseResult,
} from "../pagination/keyset-cursor.js";

export type StreamMessageCursor = KeysetCursor;
export type CursorParseResult = KeysetCursorParseResult;

export function encodeStreamMessageCursor(cursor: StreamMessageCursor): string {
  return encodeKeysetCursor(cursor);
}

export function decodeStreamMessageCursor(raw: string): CursorParseResult {
  return decodeKeysetCursor(raw);
}

/** Resume cursor payload: exclusive lower bound on membership_seq. */
export type StreamResumeCursor = {
  /** membership_seq already consumed; next page is seq > s. */
  s: number;
};

export type StreamResumeCursorParseResult =
  { ok: true; value: StreamResumeCursor } | { ok: false; message: string };

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/** Inclusive: 0 (start-of-stream) .. Number.MAX_SAFE_INTEGER. */
export const STREAM_RESUME_SEQ_MIN = 0;
export const STREAM_RESUME_SEQ_MAX = Number.MAX_SAFE_INTEGER;

export function encodeStreamResumeCursor(cursor: StreamResumeCursor): string {
  const payload = JSON.stringify({ s: cursor.s });
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeStreamResumeCursor(raw: string): StreamResumeCursorParseResult {
  if (typeof raw !== "string" || raw.length === 0 || !BASE64URL_RE.test(raw)) {
    return { ok: false, message: "is not a valid cursor" };
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return { ok: false, message: "is not a valid cursor" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, message: "is not a valid cursor" };
  }
  const obj = parsed as Record<string, unknown>;
  if (Object.keys(obj).length !== 1 || !("s" in obj)) {
    return { ok: false, message: "is not a valid cursor" };
  }
  const s = obj.s;
  if (typeof s !== "number" || !Number.isSafeInteger(s)) {
    return { ok: false, message: "is not a valid cursor" };
  }
  if (s < STREAM_RESUME_SEQ_MIN || s > STREAM_RESUME_SEQ_MAX) {
    return { ok: false, message: "is not a valid cursor" };
  }
  return { ok: true, value: { s } };
}
