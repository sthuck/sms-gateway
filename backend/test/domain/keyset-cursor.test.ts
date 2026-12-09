import { describe, expect, it } from "vitest";
import {
  KEYSET_CURSOR_MAX_US,
  decodeKeysetCursor,
  encodeKeysetCursor,
} from "../../src/domain/pagination/keyset-cursor.js";

const ID = "00000000-0000-4000-8000-000000000001";

describe("keyset cursor codec", () => {
  it("round-trips microsecond timestamps", () => {
    const t = 1_714_521_600_123_456;
    const encoded = encodeKeysetCursor({ t, id: ID });
    const decoded = decodeKeysetCursor(encoded);
    expect(decoded).toEqual({ ok: true, value: { t, id: ID } });
  });

  it("rejects garbage base64", () => {
    expect(decodeKeysetCursor("!!!not-base64!!!").ok).toBe(false);
  });

  it("rejects bad JSON", () => {
    const raw = Buffer.from("{not-json", "utf8").toString("base64url");
    expect(decodeKeysetCursor(raw).ok).toBe(false);
  });

  it("rejects out-of-range / negative timestamps", () => {
    expect(decodeKeysetCursor(encodeKeysetCursor({ t: -1, id: ID })).ok).toBe(false);
    const huge = Buffer.from(
      JSON.stringify({ t: KEYSET_CURSOR_MAX_US + 1, id: ID }),
      "utf8",
    ).toString("base64url");
    expect(decodeKeysetCursor(huge).ok).toBe(false);
  });

  it("rejects non-UUID id and extra fields", () => {
    const badId = Buffer.from(
      JSON.stringify({ t: Date.UTC(2026, 0, 1) * 1000, id: "nope" }),
      "utf8",
    ).toString("base64url");
    expect(decodeKeysetCursor(badId).ok).toBe(false);

    const extra = Buffer.from(
      JSON.stringify({ t: Date.UTC(2026, 0, 1) * 1000, id: ID, x: 1 }),
      "utf8",
    ).toString("base64url");
    expect(decodeKeysetCursor(extra).ok).toBe(false);
  });
});
