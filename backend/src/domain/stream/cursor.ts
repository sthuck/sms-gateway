/**
 * Opaque cursor for stream message listing.
 * Encodes (received_at µs, id) for stable order: received_at DESC, id DESC.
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
