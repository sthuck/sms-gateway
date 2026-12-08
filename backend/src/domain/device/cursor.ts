/**
 * Opaque cursor for owner device listing.
 * Encodes (created_at µs, id) for stable order: created_at DESC, id DESC.
 */

import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetCursor,
  type KeysetCursorParseResult,
} from "../pagination/keyset-cursor.js";

export type DeviceCursor = KeysetCursor;
export type DeviceCursorParseResult = KeysetCursorParseResult;

export function encodeDeviceCursor(cursor: DeviceCursor): string {
  return encodeKeysetCursor(cursor);
}

export function decodeDeviceCursor(raw: string): DeviceCursorParseResult {
  return decodeKeysetCursor(raw);
}
