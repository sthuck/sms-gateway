import type { Pool, PoolClient } from "pg";
import type {
  IncomingShare,
  SharedStreamListEntry,
  SharedStreamMessage,
  ShareStatus,
  StreamShare,
} from "../../domain/share/types.js";
import type {
  InsertStreamShareInput,
  ListIncomingSharesInput,
  ShareRepository,
  SharedStreamPageInput,
  SharedStreamPageResult,
} from "../../ports/outbound/share-repository.js";
import { withDbInfra } from "./infra.js";
import { withOwner } from "./with-owner.js";

type ShareRow = {
  id: string;
  owner_id: string;
  stream_id: string;
  invitee_email: string;
  grantee_id: string | null;
  status: ShareStatus;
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
  status: ShareStatus;
  invited_at: Date;
  expires_at: Date;
  accepted_at: Date | null;
  owner_display_name: string | null;
  owner_email: string;
};

type SharedStreamRow = {
  stream_id: string;
  stream_name: string;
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
    status: row.status,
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
    status: row.status,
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

const SHARE_SELECT = `
  id, owner_id, stream_id, invitee_email, grantee_id, status,
  invited_at, expires_at, accepted_at, ended_at, ended_by, last_read_at
`;

export class PgShareRepository implements ShareRepository {
  constructor(private readonly pool: Pool) {}

  insert(input: InsertStreamShareInput): Promise<StreamShare | null> {
    return withDbInfra("stream share insert failed", () =>
      withOwner(this.pool, input.ownerId, async (client) => {
        const stream = await client.query<{ id: string }>(`SELECT id FROM streams WHERE id = $1`, [
          input.streamId,
        ]);
        if (!stream.rows[0]) return null;

        const email = input.inviteeEmail.trim().toLowerCase();
        const params: unknown[] = [input.streamId, email, input.granteeId ?? null];
        let expiresSql = "DEFAULT";
        if (input.expiresAt !== undefined) {
          params.push(input.expiresAt);
          expiresSql = `$${params.length}`;
        }

        const { rows } = await client.query<ShareRow>(
          `INSERT INTO stream_shares (
             owner_id, stream_id, invitee_email, grantee_id, expires_at
           ) VALUES (
             app.current_owner_id(), $1, $2, $3, ${expiresSql}
           )
           RETURNING ${SHARE_SELECT}`,
          params,
        );
        return rows[0] ? mapShare(rows[0]) : null;
      }),
    );
  }

  listByStream(ownerId: string, streamId: string): Promise<StreamShare[] | null> {
    return withDbInfra("stream share list failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const stream = await client.query<{ id: string }>(`SELECT id FROM streams WHERE id = $1`, [
          streamId,
        ]);
        if (!stream.rows[0]) return null;

        const { rows } = await client.query<ShareRow>(
          `SELECT ${SHARE_SELECT}
           FROM stream_shares
           WHERE stream_id = $1
           ORDER BY invited_at DESC, id DESC`,
          [streamId],
        );
        return rows.map(mapShare);
      }),
    );
  }

  revoke(
    ownerId: string,
    streamId: string,
    shareId: string,
  ): Promise<"revoked" | "already_ended" | "missing"> {
    return withDbInfra("stream share revoke failed", () =>
      withOwner(this.pool, ownerId, async (client) => {
        const existing = await client.query<{ id: string; status: ShareStatus }>(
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
      }),
    );
  }

  listIncoming(input: ListIncomingSharesInput): Promise<IncomingShare[]> {
    return withDbInfra("share list incoming failed", async () => {
      const { rows } = await this.pool.query<IncomingRow>(
        `SELECT * FROM app.share_list_incoming($1)`,
        [input.viewerId],
      );
      return rows.map(mapIncoming);
    });
  }

  listSharedStreams(viewerId: string): Promise<SharedStreamListEntry[]> {
    return withDbInfra("shared stream list failed", async () => {
      const { rows } = await this.pool.query<SharedStreamRow>(
        `SELECT * FROM app.shared_stream_list($1)`,
        [viewerId],
      );
      return rows.map(mapSharedStream);
    });
  }

  respond(input: { viewerId: string; shareId: string; accept: boolean }): Promise<{
    shareId: string;
    streamId: string;
    status: "active" | "declined";
    acceptedAt: Date | null;
    endedAt: Date | null;
  } | null> {
    return withDbInfra("share respond failed", async () => {
      const { rows } = await this.pool.query<{
        share_id: string;
        stream_id: string;
        status: "active" | "declined";
        accepted_at: Date | null;
        ended_at: Date | null;
      }>(`SELECT * FROM app.share_respond($1, $2, $3)`, [
        input.viewerId,
        input.shareId,
        input.accept,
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
    });
  }

  leave(input: {
    viewerId: string;
    shareId: string;
  }): Promise<{ shareId: string; streamId: string; endedAt: Date } | null> {
    return withDbInfra("share leave failed", async () => {
      const { rows } = await this.pool.query<{
        share_id: string;
        stream_id: string;
        ended_at: Date;
      }>(`SELECT share_id, stream_id, ended_at FROM app.share_leave($1, $2)`, [
        input.viewerId,
        input.shareId,
      ]);
      const row = rows[0];
      if (!row) return null;
      return { shareId: row.share_id, streamId: row.stream_id, endedAt: row.ended_at };
    });
  }

  claimPending(input: {
    viewerId: string;
    accountEmail: string;
  }): Promise<Array<{ shareId: string; streamId: string }>> {
    return withDbInfra("claim pending shares failed", async () => {
      const { rows } = await this.pool.query<{ share_id: string; stream_id: string }>(
        `SELECT share_id, stream_id FROM app.claim_pending_shares($1, $2)`,
        [input.viewerId, input.accountEmail.trim().toLowerCase()],
      );
      return rows.map((r) => ({ shareId: r.share_id, streamId: r.stream_id }));
    });
  }

  pageMessages(input: SharedStreamPageInput): Promise<SharedStreamPageResult> {
    return withDbInfra("shared stream page failed", () => this.pageMessagesTx(input));
  }

  private async pageMessagesTx(input: SharedStreamPageInput): Promise<SharedStreamPageResult> {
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
