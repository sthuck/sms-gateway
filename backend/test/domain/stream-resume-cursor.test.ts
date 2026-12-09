import { describe, expect, it } from "vitest";
import {
  decodeStreamMessageCursor,
  decodeStreamResumeCursor,
  encodeStreamMessageCursor,
  encodeStreamResumeCursor,
} from "../../src/domain/stream/cursor.js";

const ID = "00000000-0000-4000-8000-000000000001";

describe("stream resume cursor codec (STH-80)", () => {
  it("round-trips sequence cursors", () => {
    const encoded = encodeStreamResumeCursor({ s: 42 });
    expect(decodeStreamResumeCursor(encoded)).toEqual({ ok: true, value: { s: 42 } });
  });

  it("rejects browse cursors", () => {
    const browse = encodeStreamMessageCursor({ t: Date.UTC(2026, 0, 1) * 1000, id: ID });
    expect(decodeStreamResumeCursor(browse).ok).toBe(false);
  });

  it("rejects resume cursors in browse decode", () => {
    const resume = encodeStreamResumeCursor({ s: 7 });
    expect(decodeStreamMessageCursor(resume).ok).toBe(false);
  });

  it("rejects negative / non-integer / extra fields", () => {
    const neg = Buffer.from(JSON.stringify({ s: -1 }), "utf8").toString("base64url");
    expect(decodeStreamResumeCursor(neg).ok).toBe(false);
    const float = Buffer.from(JSON.stringify({ s: 1.5 }), "utf8").toString("base64url");
    expect(decodeStreamResumeCursor(float).ok).toBe(false);
    const extra = Buffer.from(JSON.stringify({ s: 1, x: true }), "utf8").toString("base64url");
    expect(decodeStreamResumeCursor(extra).ok).toBe(false);
  });
});
