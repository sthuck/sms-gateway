import type { MessageDirection } from "../../domain/message/types.js";
import type { Stream, StreamMode, StreamRule } from "../../domain/stream/types.js";
import type { StreamMessageCursor } from "../../domain/stream/cursor.js";

export type InsertStreamInput = {
  ownerId: string;
  name: string;
  mode: StreamMode;
  rulesJson: StreamRule[];
  aiPrompt: string | null;
};

export type UpdateStreamPatch = {
  name?: string;
  mode?: StreamMode;
  rulesJson?: StreamRule[];
  aiPrompt?: string | null;
};

export type StreamMatchedBy = "rule" | "ai";

export type StreamMessageOrder = "received_at" | "sequence";

export type StreamMessageRecord = {
  id: string;
  sender: string;
  bodyCiphertext: Uint8Array;
  receivedAt: Date;
  /** `received_at` as epoch microseconds (full Postgres precision for keyset cursors). */
  receivedAtUs: number;
  deviceId: string;
  deviceMsgId: string;
  simSlot: number | null;
  direction: MessageDirection;
  matchedBy: StreamMatchedBy;
  confidence: number | null;
  streamVersion: number;
  /** Commit-ordered per-stream membership sequence (STH-80). */
  membershipSeq: number;
};

export type ListStreamMessagesBrowseInput = {
  ownerId: string;
  streamId: string;
  limit: number;
  order: "received_at";
  cursor?: StreamMessageCursor;
};

export type ListStreamMessagesResumeInput = {
  ownerId: string;
  streamId: string;
  limit: number;
  order: "sequence";
  /** Exclusive lower bound on membership_seq; omit to start from the beginning. */
  afterSeq?: number;
};

export type ListStreamMessagesInput = ListStreamMessagesBrowseInput | ListStreamMessagesResumeInput;

export type ListStreamMessagesResult = {
  /** `null` when the stream is absent under RLS (caller maps to 404). */
  messages: StreamMessageRecord[] | null;
};

export type AddStreamMembershipItem = {
  messageId: string;
  matchedBy: StreamMatchedBy;
  confidence: number | null;
  streamVersion: number;
};

export type AddStreamMembershipsInput = {
  ownerId: string;
  streamId: string;
  items: AddStreamMembershipItem[];
};

export type InsertedStreamMembership = {
  messageId: string;
  membershipSeq: number;
  matchedBy: StreamMatchedBy;
  confidence: number | null;
  streamVersion: number;
};

export type AddStreamMembershipsResult = {
  /**
   * Rows that were newly inserted. Conflicts on `(stream_id, message_id)`
   * are skipped (`ON CONFLICT DO NOTHING`) and omitted here so callers can
   * notify only for new memberships.
   */
  inserted: InsertedStreamMembership[];
};

/**
 * Owner-scoped stream persistence under RLS (`withOwner`).
 *
 * - `null` / `false` = domain absence only.
 * - Definition-changing updates bump `version`, reset `backfill_status` to
 *   `pending`, and publish `stream.reclassify` in the same transaction.
 * - Infra failures MUST throw `InfrastructureError`.
 */
export type StreamRepository = {
  insert(input: InsertStreamInput): Promise<Stream>;
  list(ownerId: string, limit: number): Promise<Stream[]>;
  /** All streams for the owner (worker classification; no UI page limit). */
  listAll(ownerId: string): Promise<Stream[]>;
  findById(ownerId: string, streamId: string): Promise<Stream | null>;
  update(input: {
    ownerId: string;
    streamId: string;
    patch: UpdateStreamPatch;
  }): Promise<Stream | null>;
  delete(ownerId: string, streamId: string): Promise<boolean>;
  /**
   * Messages belonging to the stream via `stream_membership`.
   * - `order: "received_at"` → `messages.received_at DESC, messages.id DESC`
   * - `order: "sequence"` → `stream_membership.membership_seq ASC` (resume)
   * Returns `messages: null` when the stream is not visible to the owner.
   */
  listMessages(input: ListStreamMessagesInput): Promise<ListStreamMessagesResult>;
  /**
   * Insert membership rows with commit-ordered `membership_seq` values.
   * Allocates from `streams.last_membership_seq` in the same transaction
   * (row lock serializes writers per stream until commit). Returns `null`
   * when the stream is absent. Duplicate `(stream_id, message_id)` rows are
   * ignored via `ON CONFLICT DO NOTHING` (idempotent under redelivery).
   * Re-adding a previously removed message must call this again so it
   * receives a new sequence.
   */
  addMemberships(input: AddStreamMembershipsInput): Promise<AddStreamMembershipsResult | null>;
  /**
   * Remove a membership row (e.g. before reclassify re-add). Returns false
   * when the stream or membership is absent under RLS.
   */
  removeMembership(input: {
    ownerId: string;
    streamId: string;
    messageId: string;
  }): Promise<boolean>;
};
