import { describe, expect, it } from "vitest";
import { makeIncomingShare } from "../test/streams-fixtures";
import {
  acceptedShares,
  expiredInvites,
  ownerLabel,
  pendingInviteCount,
  pendingInvites,
} from "./incoming";

const shares = [
  makeIncomingShare({ id: "p1", status: "pending" }),
  makeIncomingShare({ id: "p2", status: "pending", expires_at: "2020-01-01T00:00:00.000Z" }),
  makeIncomingShare({ id: "e1", status: "expired", expires_at: "2020-01-01T00:00:00.000Z" }),
  makeIncomingShare({ id: "a1", status: "active" }),
  makeIncomingShare({ id: "d1", status: "declined" }),
];

describe("incoming share helpers", () => {
  it("groups by the server's status without looking at expires_at", () => {
    expect(pendingInvites(shares).map((s) => s.id)).toEqual(["p1", "p2"]);
    expect(expiredInvites(shares).map((s) => s.id)).toEqual(["e1"]);
    expect(acceptedShares(shares).map((s) => s.id)).toEqual(["a1"]);
  });

  it("counts only pending invites for the badge", () => {
    expect(pendingInviteCount(shares)).toBe(2);
    expect(pendingInviteCount([])).toBe(0);
  });

  it("labels the owner by display name, then email", () => {
    expect(ownerLabel({ display_name: "Alex", email: "a@x.io" })).toBe("Alex");
    expect(ownerLabel({ display_name: " ", email: "a@x.io" })).toBe("a@x.io");
    expect(ownerLabel({ display_name: null, email: null })).toBe("another user");
    expect(ownerLabel(undefined)).toBe("another user");
  });
});
