import type { Pool, PoolClient } from "pg";
import {
  effectiveShareStatus,
  MAX_PENDING_SHARES_PER_OWNER,
  MAX_SHARES_PER_STREAM,
  ShareError,
} from "../../domain/share/index.js";
import type {
  IncomingShare,
  SharedStreamListEntry,
  SharedStreamMessage,
  StoredShareStatus,
  StreamShare,
} from "../../domain/share/types.js";
import { InfrastructureError } from "../../domain/errors.js";
import type {
  InsertStreamShareInput,
  InsertStreamShareResult,
  ListIncomingSharesInput,
  ShareRepository,
  SharedStreamPageInput,
  SharedStreamPageResult,
} from "../../ports/outbound/share-repository.js";
import { withOwner } from "./with-owner.js";

type ShareRow = {
  id: string;
  owner_id: string;
  stream_id: string;
  invitee_email: string;
  grantee_id: string | null;
  status: StoredShareStatus;
  invited_at: Date;
  expires_at: Date;
  accepted_at: Date | null;
  ended_at: Date | null;
  ended_by: string | null;
  last_read_at: Date | null;
};

type IncomingRow = {
  share_id: string;
  stream_id: string;
  stream_name: string;
  status: StoredShareStatus;
  invited_at: Date;
  expires_at: Date;
  accepted_at: Date | null;
  owner_display_name: string | null;
  owner_email: string;
};

type SharedStreamRow = {
  stream_id: string;
  stream_name: string;
  mode: "rules" | "ai" | "hybrid";
  version: number;
  backfill_status: "pending" | "running" | "completed" | "failed";
  created_at: Date;
  updated_at: Date;
  owner_display_name: string | null;
  owner_email: string;
  share_id: string;
  accepted_at: Date | null;
};

type PageRow = {
  id: string;
  sender: string;
  body_ciphertext: Buffer;
  received_at: Date;
  received_at_us: string | number | bigint;
  direction: "inbound" | "outbound";
  device_id: string;
  device_msg_id: string;
  owner_id: string;
  membership_seq: string | number | bigint;
};

function asNumber(value: string | number | bigint): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return Number(value);
}

function mapShare(row: ShareRow): StreamShare {
  return {
    id: row.id,
    ownerId: row.owner_id,
    streamId: row.stream_id,
    inviteeEmail: row.invitee_email,
    granteeId: row.grantee_id,
    status: effectiveShareStatus(row.status, row.expires_at),
    invitedAt: row.invited_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    endedAt: row.ended_at,
    endedBy: row.ended_by,
    lastReadAt: row.last_read_at,
  };
}

function mapIncoming(row: IncomingRow): IncomingShare {
  return {
    shareId: row.share_id,
    streamId: row.stream_id,
    streamName: row.stream_name,
    status: effectiveShareStatus(row.status, row.expires_at),
    invitedAt: row.invited_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    ownerDisplayName: row.owner_display_name,
    ownerEmail: row.owner_email,
  };
}

function mapSharedStream(row: SharedStreamRow): SharedStreamListEntry {
  return {
    streamId: row.stream_id,
    streamName: row.stream_name,
    mode: row.mode,
    version: row.version,
    backfillStatus: row.backfill_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ownerDisplayName: row.owner_display_name,
    ownerEmail: row.owner_email,
    shareId: row.share_id,
    acceptedAt: row.accepted_at,
  };
}

function mapPageRow(row: PageRow): SharedStreamMessage {
  return {
    id: row.id,
    sender: row.sender,
    bodyCiphertext: row.body_ciphertext,
    receivedAt: row.received_at,
    receivedAtUs: asNumber(row.received_at_us),
    direction: row.direction,
    deviceId: row.device_id,
    deviceMsgId: row.device_msg_id,
    ownerId: row.owner_id,
    membershipSeq: asNumber(row.membership_seq),
  };
}

function pgErrorCode(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur; i += 1) {
    if (typeof cur === "object" && cur !== null && "code" in cur) {
      const code = (cur as { code?: unknown }).code;
      if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    }
    if (typeof cur === "object" && cur !== null && "cause" in cur) {
      cur = (cur as { cause?: unknown }).cause;
      continue;
    }
    break;
  }
  return undefined;
}

function isShareConstraintViolation(err: unknown): boolean {
  const code = pgErrorCode(err);
  // 23503 foreign_key_violation, 23514 check_violation
  return code === "23503" || code === "23514";
}

function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === "23505";
}

const SHARE_SELECT = `
  id, owner_id, stream_id, invitee_email, grantee_id, status,
  invited_at, expires_at, accepted_at, ended_at, ended_by, last_read_at
`;

/** True when a live share already covers this stream + invitee_email (STH-85). */
async function hasLiveEmailDuplicate(
  client: PoolClient,
  streamId: string,
  inviteeEmail: string,
): Promise<boolean> {
  const byEmail = await client.query<{ id: string }>(
    `SELECT id
     FROM stream_shares
     WHERE stream_id = $1
       AND invitee_email = $2
       AND (
         status = 'active'
         OR (status = 'pending' AND expires_at > now())
       )
     LIMIT 1`,
    [streamId, inviteeEmail],
  );
  return Boolean(byEmail.rows[0]);
}

/** True when the grantee already has a live share on this stream. */
async function hasLiveGranteeShare(
  client: PoolClient,
  streamId: string,
  granteeId: string,
): Promise<boolean> {
  const byGrantee = await client.query<{ id: string }>(
    `SELECT id
     FROM stream_shares
     WHERE stream_id = $1
       AND grantee_id = $2
       AND (
         status = 'active'
         OR (status = 'pending' AND expires_at > now())
       )
     LIMIT 1`,
    [streamId, granteeId],
  );
  return Boolean(byGrantee.rows[0]);
}

/**
 * Serialize invite-cap checks per owner for the rest of this transaction (STH-107).
 * One owner-scoped lock covers both the per-stream live cap and the per-owner
 * pending cap (each stream has exactly one owner). Keyed on owner_id, never email.
 * Uses a transaction-scoped advisory lock so FORCE RLS / withOwner do not need a
 * FOR UPDATE row the app role can always see.
 */
async function lockInviteCaps(client: PoolClient, ownerId: string): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('invite-caps:' || $1::text, 0))`,
    [ownerId],
  );
}

/** Move expired pending rows out of the live unique indexes before insert. */
async function retireExpiredPending(
  client: PoolClient,
  streamId: string,
  inviteeEmail: string,
  granteeId: string | null,
): Promise<void> {
  await client.query(
    `UPDATE stream_shares
     SET status = 'revoked', ended_at = now(), ended_by = app.current_owner_id()
     WHERE stream_id = $1
       AND status = 'pending'
       AND expires_at < now()
       AND (
         invitee_email = $2
         OR ($3::uuid IS NOT NULL AND grantee_id = $3)
       )`,
    [streamId, inviteeEmail, granteeId],
  );
}

export class PgShareRepository implements ShareRepository {
  constructor(private readonly pool: Pool) {}

  insert(input: InsertStreamShareInput): Promise<InsertStreamShareResult> {
    return (async () => {
      try {
        return await withOwner(this.pool, input.ownerId, async (client) => {
          const stream = await client.query<{ id: string }>(
            `SELECT id FROM streams WHERE id = $1`,
            [input.streamId],
          );
          if (!stream.rows[0]) return null;

          // Cap serialization before COUNT+INSERT (and before expiry retirement that
          // feeds those counts). Accept/decline/leave do not raise either cap.
          await lockInviteCaps(client, input.ownerId);

          const email = input.inviteeEmail.trim().toLowerCase();
          const requestedGrantee = input.granteeId ?? null;

          await retireExpiredPending(client, input.streamId, email, requestedGrantee);

          // Caps before email dedupe so status cannot depend on account existence (STH-85).
          const liveCount = await client.query<{ n: string }>(
            `SELECT COUNT(*)::text AS n
             FROM stream_shares
             WHERE stream_id = $1
               AND (
                 status = 'active'
                 OR (status = 'pending' AND expires_at > now())
               )`,
            [input.streamId],
          );
          if (Number(liveCount.rows[0]?.n ?? 0) >= MAX_SHARES_PER_STREAM) {
            return { outcome: "limit_exceeded", limit: "per_stream" };
          }

          const pendingCount = await client.query<{ n: string }>(
            `SELECT COUNT(*)::text AS n
             FROM stream_shares
             WHERE status = 'pending'
               AND expires_at > now()`,
          );
          if (Number(pendingCount.rows[0]?.n ?? 0) >= MAX_PENDING_SHARES_PER_OWNER) {
            return { outcome: "limit_exceeded", limit: "pending_owner" };
          }

          if (await hasLiveEmailDuplicate(client, input.streamId, email)) {
            // STH-84: never return the existing row (enumeration oracle).
            return { outcome: "existing" };
          }

          // Bind only when this grantee has no live share yet; otherwise insert
          // unbound so the list grows like an unknown-email invite (STH-85).
          let bindGrantee = requestedGrantee;
          if (
            bindGrantee != null &&
            (await hasLiveGranteeShare(client, input.streamId, bindGrantee))
          ) {
            bindGrantee = null;
          }

          const insertShare = async (granteeId: string | null): Promise<StreamShare | null> => {
            const params: unknown[] = [input.streamId, email, granteeId];
            let expiresSql = "DEFAULT";
            if (input.expiresAt !== undefined) {
              params.push(input.expiresAt);
              expiresSql = `$${params.length}`;
            }
            await client.query("SAVEPOINT share_insert");
            try {
              const { rows } = await client.query<ShareRow>(
                `INSERT INTO stream_shares (
                   owner_id, stream_id, invitee_email, grantee_id, expires_at
                 ) VALUES (
                   app.current_owner_id(), $1, $2, $3, ${expiresSql}
                 )
                 RETURNING ${SHARE_SELECT}`,
                params,
              );
              await client.query("RELEASE SAVEPOINT share_insert");
              return rows[0] ? mapShare(rows[0]) : null;
            } catch (err) {
              await client.query("ROLLBACK TO SAVEPOINT share_insert");
              throw err;
            }
          };

          const finishCreated = async (share: StreamShare): Promise<InsertStreamShareResult> => {
            if (input.inviteAudit) {
              await client.query(
                `INSERT INTO audit_log (
                   owner_id, actor_type, actor_id, action, stream_id, target_type, target_id, ip
                 ) VALUES (
                   app.current_owner_id(),
                   'owner_session',
                   $1,
                   'share.invite',
                   $2,
                   'stream_share',
                   $3,
                   $4::inet
                 )`,
                [input.inviteAudit.actorId, input.streamId, share.id, input.inviteAudit.ip ?? null],
              );
            }
            return { outcome: "created", share };
          };

          try {
            const created = await insertShare(bindGrantee);
            return created ? await finishCreated(created) : null;
          } catch (err) {
            if (isUniqueViolation(err)) {
              if (await hasLiveEmailDuplicate(client, input.streamId, email)) {
                return { outcome: "existing" };
              }
              // Grantee unique race: fall back to an unbound pending row.
              if (bindGrantee != null) {
                try {
                  const unbound = await insertShare(null);
                  return unbound ? await finishCreated(unbound) : null;
                } catch (retryErr) {
                  if (isUniqueViolation(retryErr)) {
                    return { outcome: "existing" };
                  }
                  if (isShareConstraintViolation(retryErr)) {
                    throw new ShareError(
                      "invalid_request",
                      400,
                      "Share violates stream ownership or invite constraints",
                    );
                  }
                  throw retryErr;
                }
              }
              return { outcome: "existing" };
            }
            if (isShareConstraintViolation(err)) {
              throw new ShareError(
                "invalid_request",
                400,
                "Share violates stream ownership or invite constraints",
              );
            }
            throw err;
          }
        });
      } catch (err) {
        if (err instanceof ShareError) throw err;
        throw InfrastructureError.wrap(err, "stream share insert failed");
      }
    })();
  }

  listByStream(ownerId: string, streamId: string): Promise<StreamShare[] | null> {
    return (async () => {
      try {
        return await withOwner(this.pool, ownerId, async (client) => {
          const stream = await client.query<{ id: string }>(
            `SELECT id FROM streams WHERE id = $1`,
            [streamId],
          );
          if (!stream.rows[0]) return null;

          const { rows } = await client.query<ShareRow>(
            `SELECT ${SHARE_SELECT}
             FROM stream_shares
             WHERE stream_id = $1
             ORDER BY invited_at DESC, id DESC`,
            [streamId],
          );
          return rows.map(mapShare);
        });
      } catch (err) {
        throw InfrastructureError.wrap(err, "stream share list failed");
      }
    })();
  }

  revoke(
    ownerId: string,
    streamId: string,
    shareId: string,
  ): Promise<"revoked" | "already_ended" | "missing"> {
    return (async () => {
      try {
        return await withOwner(this.pool, ownerId, async (client) => {
          const existing = await client.query<{ id: string; status: StoredShareStatus }>(
            `SELECT id, status FROM stream_shares
             WHERE id = $1 AND stream_id = $2`,
            [shareId, streamId],
          );
          const row = existing.rows[0];
          if (!row) return "missing";
          if (row.status === "declined" || row.status === "revoked") return "already_ended";

          await client.query(
            `UPDATE stream_shares
             SET status = 'revoked', ended_at = now(), ended_by = app.current_owner_id()
             WHERE id = $1 AND stream_id = $2
               AND status IN ('pending', 'active')`,
            [shareId, streamId],
          );
          return "revoked";
        });
      } catch (err) {
        throw InfrastructureError.wrap(err, "stream share revoke failed");
      }
    })();
  }

  listIncoming(input: ListIncomingSharesInput): Promise<IncomingShare[]> {
    return (async () => {
      try {
        const { rows } = await this.pool.query<IncomingRow>(
          `SELECT * FROM app.share_list_incoming($1)`,
          [input.viewerId],
        );
        return rows.map(mapIncoming);
      } catch (err) {
        throw InfrastructureError.wrap(err, "share list incoming failed");
      }
    })();
  }

  listSharedStreams(viewerId: string, limit?: number): Promise<SharedStreamListEntry[]> {
    return (async () => {
      try {
        if (limit !== undefined) {
          const { rows } = await this.pool.query<SharedStreamRow>(
            `SELECT * FROM app.shared_stream_list($1)
             ORDER BY accepted_at DESC NULLS LAST, share_id DESC
             LIMIT $2`,
            [viewerId, limit],
          );
          return rows.map(mapSharedStream);
        }
        const { rows } = await this.pool.query<SharedStreamRow>(
          `SELECT * FROM app.shared_stream_list($1)`,
          [viewerId],
        );
        return rows.map(mapSharedStream);
      } catch (err) {
        throw InfrastructureError.wrap(err, "shared stream list failed");
      }
    })();
  }

  respond(input: {
    viewerId: string;
    shareId: string;
    accept: boolean;
    ip?: string | null;
  }): Promise<{
    shareId: string;
    streamId: string;
    status: "active" | "declined";
    acceptedAt: Date | null;
    endedAt: Date | null;
  } | null> {
    return (async () => {
      try {
        const { rows } = await this.pool.query<{
          share_id: string;
          stream_id: string;
          status: "active" | "declined";
          accepted_at: Date | null;
          ended_at: Date | null;
        }>(`SELECT * FROM app.share_respond($1, $2, $3, $4::inet)`, [
          input.viewerId,
          input.shareId,
          input.accept,
          input.ip ?? null,
        ]);
        const updated = rows[0];
        if (!updated) return null;
        return {
          shareId: updated.share_id,
          streamId: updated.stream_id,
          status: updated.status,
          acceptedAt: updated.accepted_at,
          endedAt: updated.ended_at,
        };
      } catch (err) {
        if (isUniqueViolation(err)) return null;
        throw InfrastructureError.wrap(err, "share respond failed");
      }
    })();
  }

  leave(input: {
    viewerId: string;
    shareId: string;
    ip?: string | null;
  }): Promise<{ shareId: string; streamId: string; endedAt: Date } | null> {
    return (async () => {
      try {
        const { rows } = await this.pool.query<{
          share_id: string;
          stream_id: string;
          ended_at: Date;
        }>(`SELECT share_id, stream_id, ended_at FROM app.share_leave($1, $2, $3::inet)`, [
          input.viewerId,
          input.shareId,
          input.ip ?? null,
        ]);
        const row = rows[0];
        if (!row) return null;
        return { shareId: row.share_id, streamId: row.stream_id, endedAt: row.ended_at };
      } catch (err) {
        throw InfrastructureError.wrap(err, "share leave failed");
      }
    })();
  }

  claimPending(input: {
    viewerId: string;
    accountEmail: string;
  }): Promise<Array<{ shareId: string; streamId: string }>> {
    return (async () => {
      try {
        const { rows } = await this.pool.query<{ share_id: string; stream_id: string }>(
          `SELECT share_id, stream_id FROM app.claim_pending_shares($1, $2)`,
          [input.viewerId, input.accountEmail.trim().toLowerCase()],
        );
        return rows.map((r) => ({ shareId: r.share_id, streamId: r.stream_id }));
      } catch (err) {
        if (isUniqueViolation(err)) return [];
        throw InfrastructureError.wrap(err, "claim pending shares failed");
      }
    })();
  }

  pageMessages(input: SharedStreamPageInput): Promise<SharedStreamPageResult> {
    return (async () => {
      try {
        return await this.pageMessagesTx(input);
      } catch (err) {
        if (err instanceof ShareError) throw err;
        throw InfrastructureError.wrap(err, "shared stream page failed");
      }
    })();
  }

  private async pageMessagesTx(input: SharedStreamPageInput): Promise<SharedStreamPageResult> {
    const order = input.order as string;
    if (order !== "received_at" && order !== "sequence") {
      throw new ShareError("invalid_request", 400, "order must be received_at or sequence");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const allowed = await hasActiveShare(client, input.viewerId, input.streamId);
      if (!allowed) {
        await client.query("ROLLBACK");
        return { messages: null };
      }

      const limit = input.limit;
      const ip = input.ip ?? null;
      let rows: PageRow[];

      if (input.order === "sequence") {
        const result = await client.query<PageRow>(
          `SELECT * FROM app.shared_stream_page(
             $1::uuid, $2::uuid, $3::int, 'sequence',
             NULL::bigint, NULL::uuid, $4::bigint, $5::inet
           )`,
          [input.viewerId, input.streamId, limit, input.afterSeq ?? 0, ip],
        );
        rows = result.rows;
      } else {
        const cursorT = input.cursor?.t ?? null;
        const cursorId = input.cursor?.id ?? null;
        const result = await client.query<PageRow>(
          `SELECT * FROM app.shared_stream_page(
             $1::uuid, $2::uuid, $3::int, 'received_at',
             $4::bigint, $5::uuid, NULL::bigint, $6::inet
           )`,
          [input.viewerId, input.streamId, limit, cursorT, cursorId, ip],
        );
        rows = result.rows;
      }

      await client.query("COMMIT");
      return { messages: rows.map(mapPageRow) };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

async function hasActiveShare(
  client: PoolClient,
  viewerId: string,
  streamId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ stream_id: string }>(
    `SELECT stream_id FROM app.shared_stream_list($1) WHERE stream_id = $2`,
    [viewerId, streamId],
  );
  return rows.length > 0;
}
