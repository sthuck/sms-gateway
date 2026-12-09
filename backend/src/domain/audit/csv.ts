import { AUDIT_CSV_COLUMNS } from "./types.js";

/**
 * Neutralise CSV formula injection: prefix cells that start with
 * `=`, `+`, `-`, `@`, tab, or CR with a leading `'`.
 */
export function neutralizeCsvFormula(value: string): string {
  if (value.length === 0) return value;
  const first = value[0]!;
  if (
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r"
  ) {
    return `'${value}`;
  }
  return value;
}

export function escapeCsvCell(raw: string | null | undefined): string {
  const value = neutralizeCsvFormula(raw ?? "");
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function auditCsvHeader(): string {
  return AUDIT_CSV_COLUMNS.join(",");
}

export type AuditCsvRow = {
  id: string;
  occurredAt: Date;
  actorType: string;
  actorId: string;
  action: string;
  streamId: string | null;
  messageCount: number | null;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
};

export function auditEntryToCsvRow(entry: AuditCsvRow): string {
  const cells = [
    entry.id,
    entry.occurredAt.toISOString(),
    entry.actorType,
    entry.actorId,
    entry.action,
    entry.streamId ?? "",
    entry.messageCount === null || entry.messageCount === undefined
      ? ""
      : String(entry.messageCount),
    entry.targetType ?? "",
    entry.targetId ?? "",
    entry.ip ?? "",
    entry.userAgent ?? "",
    JSON.stringify(entry.metadata ?? {}),
  ];
  return cells.map(escapeCsvCell).join(",");
}
