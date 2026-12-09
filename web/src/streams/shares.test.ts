import { describe, expect, it } from "vitest";
import { makeShare } from "../test/streams-fixtures";
import {
  activeShareCount,
  canRevokeShare,
  rulesChangeWarning,
  SHARE_STATUS_LABELS,
} from "./shares";

describe("share helpers", () => {
  it("labels every server status, including expired", () => {
    expect(SHARE_STATUS_LABELS).toEqual({
      pending: "Pending",
      active: "Active",
      declined: "Declined",
      revoked: "Revoked",
      expired: "Expired",
    });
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
      makeShare({ id: "d", status: "expired" }),
    ];
    expect(activeShareCount(shares)).toBe(2);
    expect(rulesChangeWarning(2)).toBe("Changing rules changes what 2 people see");
    expect(rulesChangeWarning(1)).toBe("Changing rules changes what 1 person sees");
  });
});
