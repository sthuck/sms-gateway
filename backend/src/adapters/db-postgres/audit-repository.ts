import type { Pool, QueryResultRow } from "pg";
import type {
  AppendAuditInput,
  AuditEntryRecord,
  AuditListFilters,
  AuditRepository,
  ExportAuditEntriesInput,
  ListAuditEntriesInput,
} from "../../ports/outbound/audit-repository.js";
import type { AuditActorType, AuditTargetType } from "../../domain/audit/index.js";
import { withDbInfra } from "./infra.js";
import { withOwner } from "./with-owner.js";

type AuditRow = {
  id: string;
  owner_id: string;
  actor_type: AuditActorType;
  actor_id: string;
  action: string;
  stream_id: string | null;
  message_count: number | null;
  target_type: AuditTargetType | null;
  target_id: string | null;
  ip: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown> | null;
  at: Date;
  at_us: string;
};

const SELECT_COLS = `
  id,
  owner_id,
  actor_type,
  actor_id,
  action,
  stream_id,
  message_count,
  target_type,
  target_id,
  host(ip)::text AS ip,
  user_agent,
  metadata,
  at,
  (EXTRACT(EPOCH FROM at) * 1000000)::bigint AS at_us
`;

function mapRow(row: AuditRow): AuditEntryRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    streamId: row.stream_id,
    messageCount: row.message_count,
    targetType: row.target_type,
    targetId: row.target_id,
    ip: row.ip,
    userAgent: row.user_agent,
    metadata: row.metadata ?? {},
    occurredAt: row.at,
    occurredAtUs: Number(row.at_us),
  };
}

function buildFilterClause(filters: AuditListFilters, params: unknown[]): string {
  const clauses: string[] = [];
  if (filters.actions && filters.actions.length > 0) {
    params.push(filters.actions);
    clauses.push(`action = ANY($${params.length}::text[])`);
  }
  if (filters.actorTypes && filters.actorTypes.length > 0) {
    params.push(filters.actorTypes);
    clauses.push(`actor_type = ANY($${params.length}::audit_actor_type[])`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`at >= $${params.length}::timestamptz`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`at < $${params.length}::timestamptz`);
  }
  if (filters.streamIds && filters.streamIds.length > 0) {
    params.push(filters.streamIds);
    clauses.push(`stream_id = ANY($${params.length}::uuid[])`);
  }
  return clauses.length > 0 ? `AND ${clauses.join(" AND ")}` : "";
}

export class PgAuditRepository implements AuditRepository {
  constructor(private readonly pool: Pool) {}

  append(input: AppendAuditInput): Promise<void> {
    return withDbInfra("audit append failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        await client.query(
          `INSERT INTO audit_log (
             owner_id, actor_type, actor_id, action, stream_id, message_count,
             target_type, target_id, ip, user_agent, metadata
           ) VALUES (
             app.current_owner_id(),
             $1,
             $2,
             $3,
             $4,
             $5,
             $6,
             $7,
             $8::inet,
             $9,
             $10::jsonb
           )`,
          [
            input.actorType,
            input.actorId,
            input.action,
            input.streamId ?? null,
            input.messageCount ?? null,
            input.targetType ?? null,
            input.targetId ?? null,
            input.ip ?? null,
            input.userAgent ?? null,
            JSON.stringify(input.metadata ?? {}),
          ],
        );
      }),
    );
  }

  list(input: ListAuditEntriesInput): Promise<AuditEntryRecord[]> {
    return withDbInfra("audit list failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const params: unknown[] = [];
        const filterSql = buildFilterClause(input.filters, params);

        let cursorSql = "";
        if (input.cursor) {
          params.push(input.cursor.occurredAtUs);
          params.push(input.cursor.id);
          cursorSql = `AND (at, id) < (
            'epoch'::timestamptz + $${params.length - 1} * interval '1 microsecond',
            $${params.length}::uuid
          )`;
        }

        params.push(input.limit);
        const { rows } = await client.query<AuditRow>(
          `SELECT ${SELECT_COLS}
           FROM audit_log
           WHERE TRUE
             ${filterSql}
             ${cursorSql}
           ORDER BY at DESC, id DESC
           LIMIT $${params.length}`,
          params,
        );
        return rows.map(mapRow);
      }),
    );
  }

  wouldTruncate(input: ExportAuditEntriesInput): Promise<boolean> {
    return withDbInfra("audit export truncate probe failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const params: unknown[] = [];
        const filterSql = buildFilterClause(input.filters, params);
        params.push(input.maxRows + 1);
        const { rows } = await client.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM (
             SELECT 1
             FROM audit_log
             WHERE TRUE
               ${filterSql}
             ORDER BY at DESC, id DESC
             LIMIT $${params.length}
           ) capped`,
          params,
        );
        return Number(rows[0]?.n ?? 0) > input.maxRows;
      }),
    );
  }

  export(input: ExportAuditEntriesInput): AsyncIterable<AuditEntryRecord> {
    const pool = this.pool;
    return {
      async *[Symbol.asyncIterator]() {
        const pageSize = 500;
        let cursor: { occurredAtUs: number; id: string } | undefined;
        let yielded = 0;

        while (yielded < input.maxRows) {
          const limit = Math.min(pageSize, input.maxRows - yielded);
          const page = await withDbInfra("audit export failed", () =>
            withOwner(pool, input.ownerId, async (client) => {
              const params: unknown[] = [];
              const filterSql = buildFilterClause(input.filters, params);
              let cursorSql = "";
              if (cursor) {
                params.push(cursor.occurredAtUs);
                params.push(cursor.id);
                cursorSql = `AND (at, id) < (
                  'epoch'::timestamptz + $${params.length - 1} * interval '1 microsecond',
                  $${params.length}::uuid
                )`;
              }
              params.push(limit);
              const { rows } = await client.query<AuditRow>(
                `SELECT ${SELECT_COLS}
                 FROM audit_log
                 WHERE TRUE
                   ${filterSql}
                   ${cursorSql}
                 ORDER BY at DESC, id DESC
                 LIMIT $${params.length}`,
                params,
              );
              return rows.map(mapRow);
            }),
          );

          if (page.length === 0) return;

          for (const row of page) {
            yield row;
            yielded += 1;
            if (yielded >= input.maxRows) return;
          }

          const last = page[page.length - 1]!;
          cursor = { occurredAtUs: last.occurredAtUs, id: last.id };
          if (page.length < limit) return;
        }
      },
    };
  }
}

/**
 * Call SECURITY DEFINER purge under `sms_audit_retention` (STH-113).
 * `sms_app` has membership with INHERIT FALSE, so SET LOCAL ROLE is required.
 * Returns deleted row count for one batch.
 */
export async function purgeAuditLogBatch(
  pool: Pool,
  cutoff: Date,
  batchSize = 1000,
): Promise<number> {
  return withDbInfra("audit purge failed", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE sms_audit_retention");
      const { rows } = await client.query<{ purge_audit_log: number } & QueryResultRow>(
        `SELECT app.purge_audit_log($1::timestamptz, $2::integer) AS purge_audit_log`,
        [cutoff, batchSize],
      );
      await client.query("COMMIT");
      return Number(rows[0]?.purge_audit_log ?? 0);
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  });
}
