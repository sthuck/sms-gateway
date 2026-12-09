import type { StreamMatchedBy } from "./stream-repository.js";

/**
 * Fired only for newly inserted `stream_membership` rows (STH-24).
 * Default adapter is a no-op; SSE / webhooks plug in later.
 */
export type MembershipCreatedEvent = {
  ownerId: string;
  streamId: string;
  messageId: string;
  matchedBy: StreamMatchedBy;
  confidence: number | null;
  streamVersion: number;
  membershipSeq: number;
};

export type MembershipNotifier = {
  notifyMembershipCreated(event: MembershipCreatedEvent): Promise<void>;
};
