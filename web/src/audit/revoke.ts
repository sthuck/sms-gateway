import type { AuditEntry } from "../api/types";
import type { RevokeTarget } from "./loaders";

export type RevokeInfo = { target: RevokeTarget; label: string; confirm: string };

/**
 * One-click revoke is offered for personal access tokens and stream shares only (the existing
 * `DELETE /v1/tokens/{id}` and `DELETE /v1/streams/{stream_id}/shares/{id}` endpoints). Devices
 * and everything else have no button here.
 */
export function revokeInfoFor(entry: AuditEntry): RevokeInfo | null {
  const id = entry.target_id;
  if (!id) return null;
  if (entry.target_type === "owner_access_token") {
    return {
      target: { kind: "token", id },
      label: "Revoke token",
      confirm: "Revoke this personal access token? Anything using it stops working immediately.",
    };
  }
  if (entry.target_type === "stream_share" && entry.stream_id) {
    return {
      target: { kind: "share", streamId: entry.stream_id, id },
      label: "Revoke share",
      confirm: "Revoke this stream share? The person loses access immediately.",
    };
  }
  return null;
}

export const shortId = (id: string) => id.slice(0, 8);
