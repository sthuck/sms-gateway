import type { StreamMessageCursor } from "../../domain/stream/cursor.js";
import type {
  IncomingShare,
  SharedStreamListEntry,
  SharedStreamMessage,
  StreamShare,
} from "../../domain/share/types.js";

export type InsertStreamShareInput = {
  ownerId: string;
  streamId: string;
  /** Stored lowercased. */
  inviteeEmail: string;
  /** Set when an account with that email already exists; never exposed to owner. */
  granteeId?: string | null;
  expiresAt?: Date;
  /**
   * When set, a successful `created` outcome writes `share.invite` into
   * `audit_log` in the **same** transaction as the insert (STH-102 / N3).
   * Keyed by the share row's `owner_id`.
   */
  inviteAudit?: {
    actorId: string;
    ip?: string | null;
  };
};

/**
 * Owner invite result (STH-84 / STH-70 / STH-85).
 * - `created`: new pending row. HTTP builds a uniform 201 from the request only
 *   (never echo the stored id / status / email). A grantee-alias address that
 *   already holds a live share is inserted unbound (`grantee_id` NULL) so the
 *   owner list grows the same way as for an unknown email.
 * - `existing`: a live share already covers this stream + invitee_email only —
 *   do **not** expose that row. Same uniform 201 as `created`. Never keyed on
 *   `grantee_id` (enumeration oracle).
 * - `limit_exceeded`: live-share or pending-owner cap hit (caller → 429). Caps
 *   are evaluated before the email dedupe so status cannot depend on whether
 *   an account exists.
 * - `null`: stream missing under the owner (caller → 404).
 */
export type InsertStreamShareResult =
  | { outcome: "created"; share: StreamShare }
  | { outcome: "existing" }
  | { outcome: "limit_exceeded"; limit: "per_stream" | "pending_owner" }
  | null;

export type ListIncomingSharesInput = {
  viewerId: string;
};

export type SharedStreamPageBrowseInput = {
  viewerId: string;
  streamId: string;
  limit: number;
  order: "received_at";
  cursor?: StreamMessageCursor;
  /** Client IP for audit_log; null omits. */
  ip?: string | null;
};

export type SharedStreamPageResumeInput = {
  viewerId: string;
  streamId: string;
  limit: number;
  order: "sequence";
  /** Exclusive lower bound on membership_seq; omit/0 to start from the beginning. */
  afterSeq?: number;
  ip?: string | null;
};

export type SharedStreamPageInput = SharedStreamPageBrowseInput | SharedStreamPageResumeInput;

export type SharedStreamPageResult = {
  /** `null` when the viewer has no active share on the stream (caller maps to 404). */
  messages: SharedStreamMessage[] | null;
};

/**
 * Stream sharing persistence (Phase 7 / STH-69 / STH-83 / STH-84).
 *
 * - Owner-scoped methods run under RLS (`withOwner`).
 * - Grantee-side methods call `SECURITY DEFINER` functions (no owner GUC).
 * - `null` / `false` / empty = domain absence or refused transition only.
 * - Constraint / validation failures throw `ShareError` (4xx-class); infra
 *   failures MUST throw `InfrastructureError`.
 * - `SharedStreamMessage` includes `deviceId` / `deviceMsgId` / `ownerId` for
 *   decrypt context. STH-73 must strip those before HTTP (`user-api.yaml`
 *   shared message fields are only id/sender/body/received_at/direction/
 *   membership_seq).
 */
export type ShareRepository = {
  /**
   * Insert a pending share for a stream the owner can see.
   * Retires expired pending rows for the same (stream, email|grantee) first.
   * Caps run before email dedupe. Duplicate live (stream, invitee_email) →
   * `{ outcome: "existing" }` with no row data. A different email for a
   * grantee who already has a live share on the stream is inserted unbound
   * (STH-85).
   */
  insert(input: InsertStreamShareInput): Promise<InsertStreamShareResult>;
  /** List all shares for a stream owned by the caller (`expired` computed on read). */
  listByStream(ownerId: string, streamId: string): Promise<StreamShare[] | null>;
  /**
   * Cancel a pending invite or revoke an active share. Idempotent: already
   * declined/revoked returns `"already_ended"`. Missing → `"missing"`.
   */
  revoke(
    ownerId: string,
    streamId: string,
    shareId: string,
  ): Promise<"revoked" | "already_ended" | "missing">;

  listIncoming(input: ListIncomingSharesInput): Promise<IncomingShare[]>;
  /**
   * Active shares visible to the viewer. When `limit` is set, at most that many
   * rows are returned (SQL LIMIT); callers that only need existence omit it.
   */
  listSharedStreams(viewerId: string, limit?: number): Promise<SharedStreamListEntry[]>;
  /**
   * Accept or decline a pending, non-expired invite claimed by the viewer.
   * Writes `share.accept` / `share.decline` into the share owner's audit_log
   * in the same transaction (STH-101). Returns `null` when refused (wrong
   * viewer, not pending, expired, or accept would create a second live share
   * for the same grantee/stream).
   */
  respond(input: {
    viewerId: string;
    shareId: string;
    accept: boolean;
    /** Client IP for audit_log; null omits. */
    ip?: string | null;
  }): Promise<{
    shareId: string;
    streamId: string;
    status: "active" | "declined";
    acceptedAt: Date | null;
    endedAt: Date | null;
  } | null>;
  /**
   * Grantee leaves an active share. Writes `share.leave` into the share
   * owner's audit_log in the same transaction (STH-101). Returns `null`
   * when refused.
   */
  leave(input: {
    viewerId: string;
    shareId: string;
    ip?: string | null;
  }): Promise<{ shareId: string; streamId: string; endedAt: Date } | null>;
  /**
   * Bind pending invites whose invitee_email matches account email (login claim).
   * Skips invites that would collide with an existing live share for the viewer.
   */
  claimPending(input: {
    viewerId: string;
    accountEmail: string;
  }): Promise<Array<{ shareId: string; streamId: string }>>;
  /**
   * Cross-tenant shared stream page via `app.shared_stream_page`.
   * Returns `{ messages: null }` when the viewer has no active share.
   * Invalid `order` throws `ShareError` (400); limit is clamped in SQL.
   */
  pageMessages(input: SharedStreamPageInput): Promise<SharedStreamPageResult>;
};
