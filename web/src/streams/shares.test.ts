import { describe, expect, it } from "vitest";
import { makeShare } from "../test/streams-fixtures";
import { activeShareCount, canRevokeShare, displayShareStatus, rulesChangeWarning } from "./shares";

const NOW = Date.parse("2026-12-10T00:00:00.000Z");

describe("share display helpers", () => {
  it("derives expired from a pending invite past its expiry only", () => {
    const past = "2026-12-09T00:00:00.000Z";
    expect(displayShareStatus(makeShare({ status: "pending", expires_at: past }), NOW)).toBe(
      "expired",
    );
    expect(
      displayShareStatus(
        makeShare({ status: "pending", expires_at: "2026-12-20T00:00:00.000Z" }),
        NOW,
      ),
    ).toBe("pending");
    expect(displayShareStatus(makeShare({ status: "active", expires_at: past }), NOW)).toBe(
      "active",
    );
    expect(displayShareStatus(makeShare({ status: "revoked", expires_at: past }), NOW)).toBe(
      "revoked",
    );
    expect(displayShareStatus(makeShare({ status: "declined" }), NOW)).toBe("declined");
  });

  it("allows revoking only pending and active shares", () => {
    expect(canRevokeShare("pending")).toBe(true);
    expect(canRevokeShare("active")).toBe(true);
    for (const status of ["declined", "revoked", "expired"] as const) {
      expect(canRevokeShare(status)).toBe(false);
    }
  });

  it("counts active shares and words the rules warning", () => {
    const shares = [
      makeShare({ id: "a", status: "active" }),
      makeShare({ id: "b", status: "pending" }),
      makeShare({ id: "c", status: "active" }),
    ];
    expect(activeShareCount(shares)).toBe(2);
    expect(rulesChangeWarning(2)).toBe("Changing rules changes what 2 people see");
    expect(rulesChangeWarning(1)).toBe("Changing rules changes what 1 person sees");
  });
});
