import type { AuditActorType, AuditTargetType } from "../../domain/audit/index.js";

export type { AuditActorType, AuditTargetType };

export type AppendAuditInput = {
  ownerId: string;
  actorType: AuditActorType;
  actorId: string;
  action: string;
  /** Optional client IP; null/undefined omits the column. */
  ip?: string | null;
  userAgent?: string | null;
  streamId?: string | null;
  messageCount?: number | null;
  targetType?: AuditTargetType | null;
  targetId?: string | null;
  /** Non-secret structured context. Defaults to `{}`. */
  metadata?: Record<string, unknown> | null;
};

export type AuditEntryRecord = {
  id: string;
  ownerId: string;
  actorType: AuditActorType;
  actorId: string;
  action: string;
  streamId: string | null;
  messageCount: number | null;
  targetType: AuditTargetType | null;
  targetId: string | null;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  /** `at` column. */
  occurredAt: Date;
  /** Epoch microseconds for keyset cursors. */
  occurredAtUs: number;
};

export type AuditListFilters = {
  actions?: string[];
  actorTypes?: AuditActorType[];
  /** Inclusive lower bound. */
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  /** Exact stream_id match (one or more UUIDs). */
  streamIds?: string[];
};

export type ListAuditEntriesInput = {
  ownerId: string;
  limit: number;
  filters: AuditListFilters;
  /** Keyset: rows strictly older than (occurredAtUs, id). */
  cursor?: { occurredAtUs: number; id: string };
};

export type ExportAuditEntriesInput = {
  ownerId: string;
  filters: AuditListFilters;
  /** Hard row cap (inclusive). */
  maxRows: number;
};

/**
 * Append-only audit log. Never pass secrets / token material in `action` or
 * `metadata`. Infra failures MUST throw `InfrastructureError`.
 */
export interface AuditRepository {
  append(input: AppendAuditInput): Promise<void>;
  list(input: ListAuditEntriesInput): Promise<AuditEntryRecord[]>;
  /**
   * Stream matching rows newest-first up to `maxRows`. Caller drives the
   * async iterator; infra failures throw `InfrastructureError`.
   */
  export(input: ExportAuditEntriesInput): AsyncIterable<AuditEntryRecord>;
  /**
   * True when more than `maxRows` matching rows exist (used to set the
   * export truncation header before streaming).
   */
  wouldTruncate(input: ExportAuditEntriesInput): Promise<boolean>;
}
