import type { ShareStatus, StreamShare } from "../api/types";

/** Owner-facing status; `expired` may come from the API or be derived from `expires_at`. */
export type ShareDisplayStatus = ShareStatus;

export const SHARE_STATUS_LABELS: Record<ShareDisplayStatus, string> = {
  pending: "Pending",
  active: "Active",
  declined: "Declined",
  revoked: "Revoked",
  expired: "Expired",
};

export function displayShareStatus(share: StreamShare, now: number): ShareDisplayStatus {
  if (share.status === "expired") return "expired";
  if (share.status === "pending" && Date.parse(share.expires_at) <= now) return "expired";
  return share.status;
}

/** Pending invites and active shares can be revoked; ended ones cannot. */
export function canRevokeShare(status: ShareDisplayStatus): boolean {
  return status === "pending" || status === "active";
}

export function activeShareCount(shares: readonly StreamShare[]): number {
  return shares.filter((share) => share.status === "active").length;
}

export function rulesChangeWarning(activeCount: number): string {
  return activeCount === 1
    ? "Changing rules changes what 1 person sees"
    : `Changing rules changes what ${activeCount} people see`;
}

/** The app URL the owner should send to the invitee; no email is sent by the server. */
export function appUrl(origin: string = window.location.origin): string {
  return `${origin}/`;
}
