import type { IncomingShare, StreamOwnerRef } from "../api/types";

/** Invites the caller can still accept or decline. Expiry is decided by the server. */
export function pendingInvites(shares: readonly IncomingShare[]): IncomingShare[] {
  return shares.filter((share) => share.status === "pending");
}

/** Past-expiry invites, which the server returns with status `expired`. */
export function expiredInvites(shares: readonly IncomingShare[]): IncomingShare[] {
  return shares.filter((share) => share.status === "expired");
}

export function acceptedShares(shares: readonly IncomingShare[]): IncomingShare[] {
  return shares.filter((share) => share.status === "active");
}

/** The badge count: exactly the invites that can still be accepted. */
export function pendingInviteCount(shares: readonly IncomingShare[]): number {
  return pendingInvites(shares).length;
}

/** Prefer the display name, then the email. */
export function ownerLabel(owner: StreamOwnerRef | undefined): string {
  return owner?.display_name?.trim() || owner?.email?.trim() || "another user";
}
