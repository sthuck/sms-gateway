/**
 * Opaque cursor for owner message listing.
 * Encodes (received_at µs, id) for stable order: received_at DESC, id DESC.
 */

import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetCursor,
  type KeysetCursorParseResult,
} from "../pagination/keyset-cursor.js";

export type MessageCursor = KeysetCursor;
export type MessageCursorParseResult = KeysetCursorParseResult;

export function encodeMessageCursor(cursor: MessageCursor): string {
  return encodeKeysetCursor(cursor);
}

export function decodeMessageCursor(raw: string): MessageCursorParseResult {
  return decodeKeysetCursor(raw);
}
