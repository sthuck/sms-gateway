import type { ShareStatus, StoredShareStatus } from "./types.js";

export type {
  IncomingShare,
  ShareStatus,
  SharedStreamListEntry,
  SharedStreamMessage,
  StoredShareStatus,
  StreamShare,
} from "./types.js";
export { ShareError, type ShareErrorCode } from "./errors.js";

/** Map a stored pending row past expires_at to the on-read `expired` status. */
export function effectiveShareStatus(
  status: StoredShareStatus | ShareStatus,
  expiresAt: Date,
  now: Date = new Date(),
): ShareStatus {
  if (status === "pending" && expiresAt.getTime() < now.getTime()) return "expired";
  if (status === "expired") return "expired";
  return status;
}
