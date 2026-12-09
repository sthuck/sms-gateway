import type { ShareStatus, StoredShareStatus } from "./types.js";

export type {
  IncomingShare,
  ShareStatus,
  SharedStreamListEntry,
  SharedStreamMessage,
  StoredShareStatus,
  StreamShare,
} from "./types.js";
export { ShareError, type ShareErrorCode, type ShareFieldError } from "./errors.js";
export {
  SHARE_INVITE_TTL_MS,
  MAX_SHARES_PER_STREAM,
  MAX_PENDING_SHARES_PER_OWNER,
  SHARE_INVITES_PER_HOUR,
  SHARE_INVITE_WINDOW_SEC,
  SHARE_READS_PER_MINUTE,
  SHARE_READ_WINDOW_SEC,
  normalizeInviteEmail,
  buildUniformInviteBody,
  type UniformInviteBody,
} from "./invite.js";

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
