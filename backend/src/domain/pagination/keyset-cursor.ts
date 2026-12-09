/**
 * Shared opaque keyset cursor for newest-first pages: `(ts DESC, id DESC)`.
 * `t` is UTC epoch **microseconds** (Postgres timestamptz precision), not JS ms.
 */

export type KeysetCursor = {
  /** Epoch microseconds (UTC). */
  t: number;
  id: string;
};

export type KeysetCursorParseResult =
  { ok: true; value: KeysetCursor } | { ok: false; message: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/** Inclusive bounds: 1970-01-01T00:00:00.000000Z .. 2200-01-01T00:00:00.000000Z */
export const KEYSET_CURSOR_MIN_US = 0;
export const KEYSET_CURSOR_MAX_US = Date.UTC(2200, 0, 1) * 1000;

export function encodeKeysetCursor(cursor: KeysetCursor): string {
  const payload = JSON.stringify({ t: cursor.t, id: cursor.id });
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeKeysetCursor(raw: string): KeysetCursorParseResult {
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
  if (Object.keys(obj).length !== 2 || !("t" in obj) || !("id" in obj)) {
    return { ok: false, message: "is not a valid cursor" };
  }
  const t = obj.t;
  const id = obj.id;
  if (typeof t !== "number" || !Number.isSafeInteger(t)) {
    return { ok: false, message: "is not a valid cursor" };
  }
  if (t < KEYSET_CURSOR_MIN_US || t > KEYSET_CURSOR_MAX_US) {
    return { ok: false, message: "is not a valid cursor" };
  }
  if (typeof id !== "string" || !UUID_RE.test(id)) {
    return { ok: false, message: "is not a valid cursor" };
  }
  return { ok: true, value: { t, id } };
}

/** Convert a JS Date (ms) to epoch microseconds (sub-ms zeros). For fakes/tests. */
export function dateToEpochUs(d: Date): number {
  return d.getTime() * 1000;
}
