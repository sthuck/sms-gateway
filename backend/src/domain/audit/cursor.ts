import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetCursor,
  type KeysetCursorParseResult,
} from "../pagination/keyset-cursor.js";

export type AuditCursor = KeysetCursor;

export function encodeAuditCursor(cursor: AuditCursor): string {
  return encodeKeysetCursor(cursor);
}

export function decodeAuditCursor(raw: string): KeysetCursorParseResult {
  return decodeKeysetCursor(raw);
}
