import type { Pool, PoolClient } from "pg";
import { MAX_AI_OPTOUTS_PER_OWNER } from "../../domain/ai/index.js";
import type { SenderAiOptout } from "../../domain/ai/types.js";
import type {
  DeleteSenderAiOptoutAudit,
  DeleteSenderAiOptoutResult,
  InsertSenderAiOptoutInput,
  InsertSenderAiOptoutResult,
  SenderAiOptoutRepository,
} from "../../ports/outbound/sender-ai-optout-repository.js";
import { withDbInfra } from "./infra.js";
import { withOwner } from "./with-owner.js";

type OptoutRow = {
  id: string;
  owner_id: string;
  sender_pattern: string;
  normalized_pattern: string;
  created_at: Date;
};

/**
 * Serialize per-owner opt-out cap checks (COUNT+INSERT) for this transaction.
 * Keyed on owner_id. Transaction-scoped advisory lock (STH-29 / self-check f).
 */
async function lockAiOptoutCaps(client: PoolClient, ownerId: string): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('sender-ai-optout:' || $1::text, 0))`,
    [ownerId],
  );
}

export class PgSenderAiOptoutRepository implements SenderAiOptoutRepository {
  constructor(private readonly pool: Pool) {}

  insert(input: InsertSenderAiOptoutInput): Promise<InsertSenderAiOptoutResult> {
    return withDbInfra("sender AI opt-out insert failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        await lockAiOptoutCaps(client, input.ownerId);

        const count = await client.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM sender_ai_optout`,
        );
        if (Number(count.rows[0]?.n ?? 0) >= MAX_AI_OPTOUTS_PER_OWNER) {
          return { outcome: "limit_exceeded" };
        }

        try {
          const { rows } = await client.query<OptoutRow>(
            `INSERT INTO sender_ai_optout (id, owner_id, sender_pattern, normalized_pattern)
             VALUES ($1, app.current_owner_id(), $2, $3)
             RETURNING id, owner_id, sender_pattern, normalized_pattern, created_at`,
            [input.id, input.pattern, input.normalized],
          );
          const row = rows[0]!;
          await client.query(
            `INSERT INTO audit_log (owner_id, actor_type, actor_id, action, ip)
             VALUES (
               app.current_owner_id(),
               'owner_session',
               $1,
               'ai_optout.create',
               $2::inet
             )`,
            [input.audit.actorId, input.audit.ip ?? null],
          );
          return { outcome: "created", optout: mapRow(row) };
        } catch (err) {
          if (isUniqueViolation(err)) {
            return { outcome: "duplicate" };
          }
          throw err;
        }
      }),
    );
  }

  list(ownerId: string): Promise<SenderAiOptout[]> {
    return withDbInfra("sender AI opt-out list failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const { rows } = await client.query<OptoutRow>(
          `SELECT id, owner_id, sender_pattern, normalized_pattern, created_at
           FROM sender_ai_optout
           ORDER BY created_at DESC, id DESC`,
        );
        return rows.map(mapRow);
      }),
    );
  }

  delete(
    ownerId: string,
    id: string,
    audit: DeleteSenderAiOptoutAudit,
  ): Promise<DeleteSenderAiOptoutResult> {
    return withDbInfra("sender AI opt-out delete failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const existing = await client.query<{ id: string }>(
          `SELECT id FROM sender_ai_optout WHERE id = $1`,
          [id],
        );
        if (!existing.rows[0]) return "missing";

        await client.query(`DELETE FROM sender_ai_optout WHERE id = $1`, [id]);
        await client.query(
          `INSERT INTO audit_log (owner_id, actor_type, actor_id, action, ip)
           VALUES (
             app.current_owner_id(),
             'owner_session',
             $1,
             'ai_optout.delete',
             $2::inet
           )`,
          [audit.actorId, audit.ip ?? null],
        );
        return "deleted";
      }),
    );
  }

  listNormalized(ownerId: string): Promise<Array<{ normalized: string }>> {
    return withDbInfra("sender AI opt-out listNormalized failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const { rows } = await client.query<{ normalized_pattern: string }>(
          `SELECT normalized_pattern FROM sender_ai_optout`,
        );
        return rows.map((r) => ({ normalized: r.normalized_pattern }));
      }),
    );
  }
}

function mapRow(row: OptoutRow): SenderAiOptout {
  return {
    id: row.id,
    ownerId: row.owner_id,
    pattern: row.sender_pattern,
    normalized: row.normalized_pattern,
    createdAt: row.created_at,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}
