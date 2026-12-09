/**
 * Share invite / access status (Phase 7).
 * `expired` is computed on read for pending rows past `expires_at`; it is never
 * stored in the `share_status` DB enum.
 */
export type ShareStatus = "pending" | "active" | "declined" | "revoked" | "expired";

/** Stored DB enum values (no `expired`). */
export type StoredShareStatus = "pending" | "active" | "declined" | "revoked";

/** Owner-facing share row (`grantee_id` never exposed on the wire). */
export type StreamShare = {
  id: string;
  ownerId: string;
  streamId: string;
  inviteeEmail: string;
  granteeId: string | null;
  status: ShareStatus;
  invitedAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  endedAt: Date | null;
  endedBy: string | null;
  lastReadAt: Date | null;
};

/** Grantee-facing invite or active share from `app.share_list_incoming`. */
export type IncomingShare = {
  shareId: string;
  streamId: string;
  streamName: string;
  status: ShareStatus;
  invitedAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  ownerDisplayName: string | null;
  ownerEmail: string;
};

/** Active shared stream entry from `app.shared_stream_list`. */
export type SharedStreamListEntry = {
  streamId: string;
  streamName: string;
  mode: "rules" | "ai" | "hybrid";
  version: number;
  backfillStatus: "pending" | "running" | "completed" | "failed";
  createdAt: Date;
  updatedAt: Date;
  ownerDisplayName: string | null;
  ownerEmail: string;
  shareId: string;
  acceptedAt: Date | null;
};

/**
 * Whitelisted shared-stream message row from `app.shared_stream_page`.
 * Includes owner id (decrypt context) and membership_seq (STH-80 resume).
 */
export type SharedStreamMessage = {
  id: string;
  sender: string;
  bodyCiphertext: Uint8Array;
  receivedAt: Date;
  receivedAtUs: number;
  direction: "inbound" | "outbound";
  deviceId: string;
  deviceMsgId: string;
  ownerId: string;
  membershipSeq: number;
};
