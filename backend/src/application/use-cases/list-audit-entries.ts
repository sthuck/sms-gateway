import {
  AUDIT_ACTOR_TYPES,
  AuditError,
  DEFAULT_AUDIT_LIST_LIMIT,
  MAX_AUDIT_LIST_LIMIT,
  decodeAuditCursor,
  encodeAuditCursor,
  redactForeignActorClientHints,
  type AuditActorType,
} from "../../domain/audit/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type {
  AuditEntryRecord,
  AuditListFilters,
  AuditRepository,
} from "../../ports/outbound/audit-repository.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ListAuditEntriesDeps = {
  audit: AuditRepository;
};

export type ListAuditEntriesInput = {
  ownerId: string;
  limit?: number;
  cursor?: string;
  action?: string | string[];
  actorType?: string | string[];
  streamId?: string | string[];
  from?: string;
  to?: string;
};

export type ListAuditEntriesResult = {
  entries: AuditEntryRecord[];
  nextCursor: string | null;
  limit: number;
};

export class ListAuditEntries {
  constructor(private readonly deps: ListAuditEntriesDeps) {}

  async execute(input: ListAuditEntriesInput): Promise<ListAuditEntriesResult> {
    const limit = resolveLimit(input.limit);
    const filters = parseFilters(input);

    let cursor: { occurredAtUs: number; id: string } | undefined;
    if (input.cursor !== undefined) {
      const parsed = decodeAuditCursor(input.cursor);
      if (!parsed.ok) {
        throw new AuditError("invalid_request", 400, "Invalid query parameters", {
          errors: [{ path: "cursor", message: parsed.message }],
        });
      }
      cursor = { occurredAtUs: parsed.value.t, id: parsed.value.id };
    }

    try {
      const rows = await this.deps.audit.list({
        ownerId: input.ownerId,
        limit: limit + 1,
        filters,
        ...(cursor ? { cursor } : {}),
      });
      const hasMore = rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      const last = slice[slice.length - 1];
      const nextCursor =
        hasMore && last ? encodeAuditCursor({ t: last.occurredAtUs, id: last.id }) : null;
      return {
        entries: slice.map(redactForeignActorClientHints),
        nextCursor,
        limit,
      };
    } catch (err) {
      if (err instanceof AuditError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "list audit entries failed");
    }
  }
}

export function resolveLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_AUDIT_LIST_LIMIT;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_AUDIT_LIST_LIMIT) {
    throw new AuditError("invalid_request", 400, "Invalid query parameters", {
      errors: [
        {
          path: "limit",
          message: `must be an integer between 1 and ${MAX_AUDIT_LIST_LIMIT}`,
        },
      ],
    });
  }
  return n;
}

export function parseFilters(input: {
  action?: string | string[];
  actorType?: string | string[];
  streamId?: string | string[];
  from?: string;
  to?: string;
}): AuditListFilters {
  const errors: Array<{ path: string; message: string }> = [];
  const filters: AuditListFilters = {};

  const actions = normalizeStringList(input.action);
  if (actions === "invalid") {
    errors.push({ path: "action", message: "must be one or more non-empty strings" });
  } else if (actions.length > 0) {
    filters.actions = actions;
  }

  const actorTypesRaw = normalizeStringList(input.actorType);
  if (actorTypesRaw === "invalid") {
    errors.push({ path: "actor_type", message: "must be one or more actor type values" });
  } else if (actorTypesRaw.length > 0) {
    const actorTypes: AuditActorType[] = [];
    for (const value of actorTypesRaw) {
      if (!(AUDIT_ACTOR_TYPES as readonly string[]).includes(value)) {
        errors.push({
          path: "actor_type",
          message: "must be one of owner_session, pat, device, grantee",
        });
        break;
      }
      actorTypes.push(value as AuditActorType);
    }
    if (actorTypes.length === actorTypesRaw.length) {
      filters.actorTypes = actorTypes;
    }
  }

  const streamIdsRaw = normalizeStringList(input.streamId);
  if (streamIdsRaw === "invalid") {
    errors.push({ path: "stream_id", message: "must be one or more UUIDs" });
  } else if (streamIdsRaw.length > 0) {
    const streamIds: string[] = [];
    for (const value of streamIdsRaw) {
      if (!UUID_RE.test(value)) {
        errors.push({ path: "stream_id", message: "must be a UUID" });
        break;
      }
      streamIds.push(value);
    }
    if (streamIds.length === streamIdsRaw.length) {
      filters.streamIds = streamIds;
    }
  }

  const from = parseRfc3339(input.from, "from", errors);
  const to = parseRfc3339(input.to, "to", errors);
  if (from) filters.from = from;
  if (to) filters.to = to;
  if (from && to && from.getTime() >= to.getTime()) {
    errors.push({ path: "from", message: "must be strictly before to" });
  }

  if (errors.length > 0) {
    throw new AuditError("invalid_request", 400, "Invalid query parameters", { errors });
  }
  return filters;
}

function normalizeStringList(raw: string | string[] | undefined): string[] | "invalid" {
  if (raw === undefined) return [];
  const values = Array.isArray(raw) ? raw : [raw];
  if (values.length === 0) return "invalid";
  for (const v of values) {
    if (typeof v !== "string" || v.length === 0 || v.length > 128) return "invalid";
  }
  return values;
}

function parseRfc3339(
  raw: string | undefined,
  path: string,
  errors: Array<{ path: string; message: string }>,
): Date | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw.length === 0) {
    errors.push({ path, message: "must be an RFC 3339 timestamp" });
    return undefined;
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    errors.push({ path, message: "must be an RFC 3339 timestamp" });
    return undefined;
  }
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) {
    errors.push({ path, message: "must be an RFC 3339 timestamp" });
    return undefined;
  }
  return d;
}
