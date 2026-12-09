import type { AuditActorType } from "../api/types";
import { datetimeLocalToIso } from "../inbox/query";

export const AUDIT_ACTOR_TYPES: readonly AuditActorType[] = [
  "owner_session",
  "pat",
  "device",
  "grantee",
];

export const AUDIT_ACTOR_LABELS: Record<AuditActorType, string> = {
  owner_session: "You (signed in)",
  pat: "Personal access token",
  device: "Device",
  grantee: "Person you shared with",
};

/** Filters as the URL carries them: repeatable `action`, `actor_type`, `stream_id`; `from`/`to`. */
export type AuditFilters = {
  action: string[];
  actorType: string[];
  streamId: string[];
  from: string;
  to: string;
};

export const EMPTY_FILTERS: AuditFilters = {
  action: [],
  actorType: [],
  streamId: [],
  from: "",
  to: "",
};

export function filtersFromSearch(search: URLSearchParams): AuditFilters {
  return {
    action: search.getAll("action"),
    actorType: search.getAll("actor_type"),
    streamId: search.getAll("stream_id"),
    from: search.get("from") ?? "",
    to: search.get("to") ?? "",
  };
}

/** Query string for the audit endpoints (no `limit`, `cursor` or `format`). */
export function filtersToSearch(filters: AuditFilters): URLSearchParams {
  const search = new URLSearchParams();
  for (const value of filters.action) search.append("action", value);
  for (const value of filters.actorType) search.append("actor_type", value);
  for (const value of filters.streamId) search.append("stream_id", value);
  if (filters.from) search.set("from", filters.from);
  if (filters.to) search.set("to", filters.to);
  return search;
}

const splitList = (raw: string) =>
  raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);

/** Read the filter form: comma/space separated lists become repeated keys, dates become RFC 3339. */
export function filtersFromForm(form: FormData): AuditFilters {
  const text = (name: string) => String(form.get(name) ?? "");
  return {
    action: splitList(text("action")),
    actorType: form.getAll("actor_type").map(String),
    streamId: splitList(text("stream_id")),
    from: datetimeLocalToIso(text("from")) ?? "",
    to: datetimeLocalToIso(text("to")) ?? "",
  };
}

/** `datetime-local` value for an RFC 3339 timestamp in the URL (local time, minutes). */
export function isoToDatetimeLocal(iso: string): string {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function hasActiveFilters(filters: AuditFilters): boolean {
  return filtersToSearch(filters).size > 0;
}

/** API path for the list (`cursor` for a later page) or the export (`format`). */
export function auditPath(
  base: "/v1/audit" | "/v1/audit/export",
  filters: AuditFilters,
  extra: { cursor?: string; format?: "csv" | "json" } = {},
): string {
  const search = filtersToSearch(filters);
  if (extra.cursor) search.set("cursor", extra.cursor);
  if (extra.format) search.set("format", extra.format);
  const query = search.toString();
  return query ? `${base}?${query}` : base;
}
