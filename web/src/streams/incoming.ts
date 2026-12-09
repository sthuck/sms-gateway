import type { IncomingShare, StreamOwnerRef } from "../api/types";

/** An invite the caller can still accept or decline (pending and not past its expiry). */
export function isActionableInvite(share: IncomingShare, now: number): boolean {
  return share.status === "pending" && Date.parse(share.expires_at) > now;
}

export function isExpiredInvite(share: IncomingShare, now: number): boolean {
  return share.status === "pending" && Date.parse(share.expires_at) <= now;
}

export function pendingInvites(shares: readonly IncomingShare[], now: number): IncomingShare[] {
  return shares.filter((share) => share.status === "pending" && !isExpiredInvite(share, now));
}

export function expiredInvites(shares: readonly IncomingShare[], now: number): IncomingShare[] {
  return shares.filter((share) => isExpiredInvite(share, now));
}

export function acceptedShares(shares: readonly IncomingShare[]): IncomingShare[] {
  return shares.filter((share) => share.status === "active");
}

/** The badge count: exactly the invites that can still be accepted. */
export function pendingInviteCount(shares: readonly IncomingShare[], now: number): number {
  return pendingInvites(shares, now).length;
}

/** Prefer the display name, then the email. */
export function ownerLabel(owner: StreamOwnerRef | undefined): string {
  return owner?.display_name?.trim() || owner?.email?.trim() || "another user";
}
