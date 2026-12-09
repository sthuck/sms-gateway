import {
  AUDIT_EXPORT_MAX_ROWS,
  AuditError,
  auditCsvHeader,
  auditEntryToCsvRow,
  redactForeignActorClientHints,
} from "../../domain/audit/index.js";
import { InfrastructureError, isInfrastructureError } from "../../domain/errors.js";
import type { AuditEntryRecord, AuditRepository } from "../../ports/outbound/audit-repository.js";
import { parseFilters } from "./list-audit-entries.js";

export type ExportAuditEntriesDeps = {
  audit: AuditRepository;
};

export type ExportAuditFormat = "csv" | "json";

export type ExportAuditEntriesInput = {
  ownerId: string;
  format?: string;
  action?: string | string[];
  actorType?: string | string[];
  streamId?: string | string[];
  from?: string;
  to?: string;
  maxRows?: number;
};

export type ExportAuditEntriesResult = {
  format: ExportAuditFormat;
  truncated: boolean;
  maxRows: number;
  /** Async line producer (CSV includes header as first yield). */
  stream: AsyncIterable<string>;
};

export class ExportAuditEntries {
  constructor(private readonly deps: ExportAuditEntriesDeps) {}

  async execute(input: ExportAuditEntriesInput): Promise<ExportAuditEntriesResult> {
    const format = resolveFormat(input.format);
    const filters = parseFilters(input);
    const maxRows = input.maxRows ?? AUDIT_EXPORT_MAX_ROWS;
    if (!Number.isInteger(maxRows) || maxRows < 1) {
      throw new AuditError("invalid_request", 400, "Invalid query parameters", {
        errors: [{ path: "limit", message: "export row cap must be a positive integer" }],
      });
    }

    try {
      const truncated = await this.deps.audit.wouldTruncate({
        ownerId: input.ownerId,
        filters,
        maxRows,
      });

      const audit = this.deps.audit;
      const ownerId = input.ownerId;
      const stream: AsyncIterable<string> = {
        async *[Symbol.asyncIterator]() {
          if (format === "csv") {
            yield `${auditCsvHeader()}\n`;
          }
          for await (const raw of audit.export({ ownerId, filters, maxRows })) {
            const entry = redactForeignActorClientHints(raw);
            yield format === "csv" ? `${toCsv(entry)}\n` : `${toNdjson(entry)}\n`;
          }
        },
      };

      return { format, truncated, maxRows, stream };
    } catch (err) {
      if (err instanceof AuditError) throw err;
      if (isInfrastructureError(err) || err instanceof InfrastructureError) throw err;
      throw InfrastructureError.wrap(err, "export audit entries failed");
    }
  }
}

export function resolveFormat(raw: unknown): ExportAuditFormat {
  if (raw === undefined || raw === null || raw === "") return "csv";
  if (raw === "csv" || raw === "json") return raw;
  throw new AuditError("invalid_request", 400, "Invalid query parameters", {
    errors: [{ path: "format", message: "must be csv or json" }],
  });
}

function toCsv(entry: AuditEntryRecord): string {
  return auditEntryToCsvRow({
    id: entry.id,
    occurredAt: entry.occurredAt,
    actorType: entry.actorType,
    actorId: entry.actorId,
    action: entry.action,
    streamId: entry.streamId,
    messageCount: entry.messageCount,
    targetType: entry.targetType,
    targetId: entry.targetId,
    ip: entry.ip,
    userAgent: entry.userAgent,
    metadata: entry.metadata,
  });
}

function toNdjson(entry: AuditEntryRecord): string {
  return JSON.stringify({
    id: entry.id,
    occurred_at: entry.occurredAt.toISOString(),
    actor_type: entry.actorType,
    actor_id: entry.actorId,
    action: entry.action,
    stream_id: entry.streamId,
    message_count: entry.messageCount,
    target_type: entry.targetType,
    target_id: entry.targetId,
    ip: entry.ip,
    user_agent: entry.userAgent,
    metadata: entry.metadata,
  });
}
