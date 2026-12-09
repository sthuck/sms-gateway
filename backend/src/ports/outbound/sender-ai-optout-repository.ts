import type { SenderAiOptout } from "../../domain/ai/types.js";

export type InsertSenderAiOptoutInput = {
  id: string;
  ownerId: string;
  pattern: string;
  normalized: string;
  /** Audit row written in the same transaction as the insert. */
  audit: {
    actorId: string;
    ip?: string | null;
  };
};

export type InsertSenderAiOptoutResult =
  | { outcome: "created"; optout: SenderAiOptout }
  | { outcome: "duplicate" }
  | { outcome: "limit_exceeded" };

export type DeleteSenderAiOptoutResult = "deleted" | "missing";

export type DeleteSenderAiOptoutAudit = {
  actorId: string;
  ip?: string | null;
};

/**
 * Owner-managed sender AI opt-out list (STH-29).
 *
 * - All methods run under `withOwner` (RLS).
 * - Infra failures MUST throw `InfrastructureError`.
 * - Insert serializes the per-owner cap with an advisory lock (COUNT+INSERT).
 * - Unique on `(owner_id, normalized_pattern)`; duplicates → `duplicate`.
 * - Delete writes `ai_optout.delete` audit in the same transaction when a row
 *   is removed (foreign/missing ids look identical under RLS → `missing`).
 */
export interface SenderAiOptoutRepository {
  insert(input: InsertSenderAiOptoutInput): Promise<InsertSenderAiOptoutResult>;
  list(ownerId: string): Promise<SenderAiOptout[]>;
  delete(
    ownerId: string,
    id: string,
    audit: DeleteSenderAiOptoutAudit,
  ): Promise<DeleteSenderAiOptoutResult>;
  /**
   * Patterns used for classifier gating. Returns normalised forms only
   * (no need for display fields on the hot path).
   */
  listNormalized(ownerId: string): Promise<Array<{ normalized: string }>>;
}
