import type { ShareStatus, StreamShare } from "../api/types";

export const SHARE_STATUS_LABELS: Record<ShareStatus, string> = {
  pending: "Pending",
  active: "Active",
  declined: "Declined",
  revoked: "Revoked",
  expired: "Expired",
};

/** Pending invites and active shares can be revoked; ended ones cannot. */
export function canRevokeShare(status: ShareStatus): boolean {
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
