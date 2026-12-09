import { describe, expect, it } from "vitest";
import { makeAuditEntry } from "../test/streams-fixtures";
import { revokeInfoFor } from "./revoke";

describe("revokeInfoFor", () => {
  it("offers revoke for personal access tokens", () => {
    const info = revokeInfoFor(
      makeAuditEntry({ target_type: "owner_access_token", target_id: "t1" }),
    );
    expect(info?.target).toEqual({ kind: "token", id: "t1" });
    expect(info?.label).toBe("Revoke token");
  });

  it("offers revoke for shares using the stream id from the entry", () => {
    const info = revokeInfoFor(
      makeAuditEntry({ target_type: "stream_share", target_id: "sh1", stream_id: "st1" }),
    );
    expect(info?.target).toEqual({ kind: "share", streamId: "st1", id: "sh1" });
  });

  it("offers nothing for devices, missing targets, or a share without a stream", () => {
    expect(revokeInfoFor(makeAuditEntry({ target_type: "device", target_id: "d1" }))).toBeNull();
    expect(revokeInfoFor(makeAuditEntry())).toBeNull();
    expect(
      revokeInfoFor(makeAuditEntry({ target_type: "owner_access_token", target_id: null })),
    ).toBeNull();
    expect(
      revokeInfoFor(
        makeAuditEntry({ target_type: "stream_share", target_id: "sh1", stream_id: null }),
      ),
    ).toBeNull();
  });
});
