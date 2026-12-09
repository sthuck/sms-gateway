import type { Pool, PoolClient } from "pg";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { MessageDirection } from "../../domain/message/types.js";
import type {
  Stream,
  StreamBackfillStatus,
  StreamMode,
  StreamRule,
} from "../../domain/stream/types.js";
import type {
  AddStreamMembershipsInput,
  AddStreamMembershipsResult,
  InsertStreamInput,
  ListStreamMessagesInput,
  ListStreamMessagesResult,
  StreamMatchedBy,
  StreamMessageRecord,
  StreamRepository,
  UpdateStreamPatch,
} from "../../ports/outbound/stream-repository.js";
import type { QueuePublisher } from "../../ports/outbound/queue-publisher.js";
import { withDbInfra } from "./infra.js";
import { withOwner } from "./with-owner.js";

type StreamRow = {
  id: string;
  owner_id: string;
  name: string;
  mode: StreamMode;
  rules_json: StreamRule[];
  ai_prompt: string | null;
  version: number;
  backfill_status: StreamBackfillStatus;
  created_at: Date;
  updated_at: Date;
};

type MembershipListRow = {
  id: string;
  sender: string;
  body_ciphertext: Buffer;
  received_at: Date;
  received_at_us: string | number | bigint;
  device_id: string;
  device_msg_id: string;
  sim_slot: number | null;
  direction: MessageDirection;
  matched_by: StreamMatchedBy;
  confidence: number | null;
  stream_version: number;
  membership_seq: string | number | bigint;
};

function epochUs(value: string | number | bigint): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value);
}

function asNumber(value: string | number | bigint): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value);
}

function mapRow(row: StreamRow): Stream {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    mode: row.mode,
    rulesJson: row.rules_json,
    aiPrompt: row.ai_prompt,
    version: row.version,
    backfillStatus: row.backfill_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMembershipRow(row: MembershipListRow): StreamMessageRecord {
  return {
    id: row.id,
    sender: row.sender,
    bodyCiphertext: new Uint8Array(row.body_ciphertext),
    receivedAt: row.received_at,
    receivedAtUs: epochUs(row.received_at_us),
    deviceId: row.device_id,
    deviceMsgId: row.device_msg_id,
    simSlot: row.sim_slot,
    direction: row.direction,
    matchedBy: row.matched_by,
    confidence: row.confidence,
    streamVersion: row.stream_version,
    membershipSeq: asNumber(row.membership_seq),
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Allocate `count` commit-ordered membership_seq values for a stream.
 *
 * Why not BIGSERIAL: sequence nextval is assigned at INSERT time, not commit
 * time. Two concurrent writers can allocate 11 and 12; if 12 commits first, a
 * resume reader that already advanced past 12 will never see 11.
 *
 * This UPDATE locks the streams row until commit, so seq N becomes visible to
 * readers only after the txn that owns it commits — and any earlier open txn
 * still holding N-k is invisible too. Callers must INSERT membership rows in
 * the same transaction.
 */
export async function allocateMembershipSeqs(
  client: PoolClient,
  streamId: string,
  count: number,
): Promise<number[] | null> {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("allocateMembershipSeqs requires count >= 1");
  }
  const { rows } = await client.query<{ last_membership_seq: string | number | bigint }>(
    `UPDATE streams
     SET last_membership_seq = last_membership_seq + $2
     WHERE id = $1
     RETURNING last_membership_seq`,
    [streamId, count],
  );
  const last = rows[0]?.last_membership_seq;
  if (last === undefined) return null;
  const end = asNumber(last);
  const start = end - count + 1;
  return Array.from({ length: count }, (_, i) => start + i);
}

export class PgStreamRepository implements StreamRepository {
  constructor(
    private readonly pool: Pool,
    private readonly queue: QueuePublisher,
  ) {}

  insert(input: InsertStreamInput): Promise<Stream> {
    return withDbInfra("stream insert failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const { rows } = await client.query<StreamRow>(
          `INSERT INTO streams (owner_id, name, mode, rules_json, ai_prompt)
           VALUES (app.current_owner_id(), $1, $2, $3::jsonb, $4)
           RETURNING id, owner_id, name, mode, rules_json, ai_prompt, version,
                     backfill_status, created_at, updated_at`,
          [input.name, input.mode, JSON.stringify(input.rulesJson), input.aiPrompt],
        );
        return mapRow(rows[0]!);
      }),
    );
  }

  list(ownerId: string, limit: number): Promise<Stream[]> {
    return withDbInfra("stream list failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const { rows } = await client.query<StreamRow>(
          `SELECT id, owner_id, name, mode, rules_json, ai_prompt, version,
                  backfill_status, created_at, updated_at
           FROM streams
           ORDER BY created_at DESC, id DESC
           LIMIT $1`,
          [limit],
        );
        return rows.map(mapRow);
      }),
    );
  }

  listAll(ownerId: string): Promise<Stream[]> {
    return withDbInfra("stream list-all failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const { rows } = await client.query<StreamRow>(
          `SELECT id, owner_id, name, mode, rules_json, ai_prompt, version,
                  backfill_status, created_at, updated_at
           FROM streams
           ORDER BY created_at DESC, id DESC`,
        );
        return rows.map(mapRow);
      }),
    );
  }

  findById(ownerId: string, streamId: string): Promise<Stream | null> {
    return withDbInfra("stream lookup failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const { rows } = await client.query<StreamRow>(
          `SELECT id, owner_id, name, mode, rules_json, ai_prompt, version,
                  backfill_status, created_at, updated_at
           FROM streams
           WHERE id = $1`,
          [streamId],
        );
        const row = rows[0];
        return row ? mapRow(row) : null;
      }),
    );
  }

  update(input: {
    ownerId: string;
    streamId: string;
    patch: UpdateStreamPatch;
  }): Promise<Stream | null> {
    return withDbInfra("stream update failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const existing = await client.query<StreamRow>(
          `SELECT id, owner_id, name, mode, rules_json, ai_prompt, version,
                  backfill_status, created_at, updated_at
           FROM streams
           WHERE id = $1
           FOR UPDATE`,
          [input.streamId],
        );
        const current = existing.rows[0];
        if (!current) return null;

        const nextName = input.patch.name ?? current.name;
        const nextMode = input.patch.mode ?? current.mode;
        const nextRules =
          input.patch.rulesJson !== undefined ? input.patch.rulesJson : current.rules_json;
        const nextPrompt =
          input.patch.aiPrompt !== undefined ? input.patch.aiPrompt : current.ai_prompt;

        const definitionChanged =
          nextMode !== current.mode ||
          !sameJson(nextRules, current.rules_json) ||
          nextPrompt !== current.ai_prompt;

        const nextVersion = definitionChanged ? current.version + 1 : current.version;
        const nextBackfill = definitionChanged ? "pending" : current.backfill_status;

        const { rows } = await client.query<StreamRow>(
          `UPDATE streams
           SET name = $2,
               mode = $3,
               rules_json = $4::jsonb,
               ai_prompt = $5,
               version = $6,
               backfill_status = $7,
               updated_at = now()
           WHERE id = $1
           RETURNING id, owner_id, name, mode, rules_json, ai_prompt, version,
                     backfill_status, created_at, updated_at`,
          [
            input.streamId,
            nextName,
            nextMode,
            JSON.stringify(nextRules),
            nextPrompt,
            nextVersion,
            nextBackfill,
          ],
        );
        const updated = mapRow(rows[0]!);

        if (definitionChanged) {
          await this.publishReclassify(client, {
            ownerId: input.ownerId,
            streamId: updated.id,
            version: updated.version,
          });
        }

        return updated;
      }),
    );
  }

  delete(ownerId: string, streamId: string): Promise<boolean> {
    return withDbInfra("stream delete failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const result = await client.query(`DELETE FROM streams WHERE id = $1`, [streamId]);
        return (result.rowCount ?? 0) > 0;
      }),
    );
  }

  listMessages(input: ListStreamMessagesInput): Promise<ListStreamMessagesResult> {
    return withDbInfra("stream messages list failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const exists = await client.query<{ id: string }>(`SELECT id FROM streams WHERE id = $1`, [
          input.streamId,
        ]);
        if (!exists.rows[0]) {
          return { messages: null };
        }

        if (input.order === "sequence") {
          const params: unknown[] = [input.streamId, input.limit];
          let cursorClause = "";
          if (input.afterSeq !== undefined) {
            params.push(input.afterSeq);
            cursorClause = `AND sm.membership_seq > $3`;
          }
          const { rows } = await client.query<MembershipListRow>(
            `SELECT m.id, m.sender, m.body_ciphertext, m.received_at,
                    (EXTRACT(EPOCH FROM m.received_at) * 1000000)::bigint AS received_at_us,
                    m.device_id, m.device_msg_id, m.sim_slot, m.direction, sm.matched_by,
                    sm.confidence, sm.stream_version, sm.membership_seq
             FROM stream_membership sm
             INNER JOIN messages m ON m.id = sm.message_id
             WHERE sm.stream_id = $1
               ${cursorClause}
             ORDER BY sm.membership_seq ASC
             LIMIT $2`,
            params,
          );
          return { messages: rows.map(mapMembershipRow) };
        }

        const params: unknown[] = [input.streamId, input.limit];
        let cursorClause = "";
        if (input.cursor) {
          // Raw column vs epoch+µs (no expression on m.received_at). No stream
          // membership index currently matches this order; see REVIEW.md.
          params.push(input.cursor.t, input.cursor.id);
          cursorClause = `AND (m.received_at, m.id) < ('epoch'::timestamptz + $3::bigint * interval '1 microsecond', $4::uuid)`;
        }

        const { rows } = await client.query<MembershipListRow>(
          `SELECT m.id, m.sender, m.body_ciphertext, m.received_at,
                  (EXTRACT(EPOCH FROM m.received_at) * 1000000)::bigint AS received_at_us,
                  m.device_id, m.device_msg_id, m.sim_slot, m.direction, sm.matched_by,
                  sm.confidence, sm.stream_version, sm.membership_seq
           FROM stream_membership sm
           INNER JOIN messages m ON m.id = sm.message_id
           WHERE sm.stream_id = $1
             ${cursorClause}
           ORDER BY m.received_at DESC, m.id DESC
           LIMIT $2`,
          params,
        );

        return { messages: rows.map(mapMembershipRow) };
      }),
    );
  }

  addMemberships(input: AddStreamMembershipsInput): Promise<AddStreamMembershipsResult | null> {
    return withDbInfra("stream membership insert failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        if (input.items.length === 0) {
          const exists = await client.query<{ id: string }>(
            `SELECT id FROM streams WHERE id = $1`,
            [input.streamId],
          );
          return exists.rows[0] ? { inserted: [] } : null;
        }

        // Allocate one seq at a time so ON CONFLICT skips do not burn a
        // contiguous block when only some rows conflict. Gaps on conflict
        // are acceptable (see docs/schema.md membership_seq notes).
        const inserted: AddStreamMembershipsResult["inserted"] = [];
        for (const item of input.items) {
          const seqs = await allocateMembershipSeqs(client, input.streamId, 1);
          if (seqs === null) return null;
          const seq = seqs[0]!;
          const result = await client.query<{
            message_id: string;
            membership_seq: string | number | bigint;
            matched_by: StreamMatchedBy;
            confidence: number | null;
            stream_version: number;
          }>(
            `INSERT INTO stream_membership (
               stream_id, message_id, owner_id, matched_by, confidence,
               stream_version, membership_seq
             ) VALUES ($1, $2, app.current_owner_id(), $3, $4, $5, $6)
             ON CONFLICT (stream_id, message_id) DO NOTHING
             RETURNING message_id, membership_seq, matched_by, confidence, stream_version`,
            [
              input.streamId,
              item.messageId,
              item.matchedBy,
              item.confidence,
              item.streamVersion,
              seq,
            ],
          );
          const row = result.rows[0];
          if (row) {
            inserted.push({
              messageId: row.message_id,
              membershipSeq: asNumber(row.membership_seq),
              matchedBy: row.matched_by,
              confidence: row.confidence,
              streamVersion: row.stream_version,
            });
          }
        }

        return { inserted };
      }),
    );
  }

  removeMembership(input: {
    ownerId: string;
    streamId: string;
    messageId: string;
  }): Promise<boolean> {
    return withDbInfra("stream membership delete failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const result = await client.query(
          `DELETE FROM stream_membership
           WHERE stream_id = $1 AND message_id = $2`,
          [input.streamId, input.messageId],
        );
        return (result.rowCount ?? 0) > 0;
      }),
    );
  }

  private async publishReclassify(
    client: PoolClient,
    opts: { ownerId: string; streamId: string; version: number },
  ): Promise<void> {
    try {
      await this.queue.publishInTx(
        client,
        {
          type: "stream.reclassify",
          owner_id: opts.ownerId,
          stream_id: opts.streamId,
          version: opts.version,
        },
        { singletonKey: `stream.reclassify:${opts.streamId}:v${opts.version}` },
      );
    } catch (err) {
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "stream.reclassify publish failed");
    }
  }
}
