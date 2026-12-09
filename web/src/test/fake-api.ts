import { vi } from "vitest";
import type {
  AiOptout,
  AnyStream,
  AuditEntry,
  IncomingShare,
  StreamMessageList,
  StreamShare,
} from "../api/types";

const ME = {
  id: "u1",
  email: "owner@example.com",
  mfa_enrolled: true,
  display_name: null,
  last_auth_method: "oidc",
  auth_method: "session",
};

export type FakeApiState = {
  incoming: IncomingShare[];
  /** When set, `GET /v1/shares/incoming` fails with this status. */
  incomingFailure: number | null;
  /** Share ids for which accept/decline/leave answer 404 (expired, withdrawn). */
  gone: Set<string>;
  streams: Record<string, AnyStream>;
  /** Message pages keyed by cursor (`""` is the first page); a missing key is a 404. */
  pages: Record<string, StreamMessageList>;
  /** When set, cursored message pages (load more) fail with this status instead of loading. */
  pageFailure: number | null;
  /** Stream ids whose reads answer 404 (revoked or expired share). */
  revokedStreams: Set<string>;
  shares: StreamShare[];
  /** AI sender opt-outs (`/v1/ai-optouts`), newest first. */
  aiOptouts: AiOptout[];
  /** When set, `GET /v1/ai-optouts` fails with this status. */
  aiOptoutsFailure: number | null;
  /** Opt-out ids whose delete answers 404 (removed elsewhere). */
  aiOptoutsGone: Set<string>;
  /** Audit entries, newest first (`/v1/audit`). */
  audit: AuditEntry[];
  /** When set, `GET /v1/audit` fails with this status. */
  auditFailure: number | null;
  /** Make `GET /v1/audit/export` report the row cap was hit. */
  auditExportTruncated: boolean;
  /** Token or share ids whose revoke answers 404 (already gone / not yours). */
  revokeGone: Set<string>;
};

export function makeFakeState(overrides: Partial<FakeApiState> = {}): FakeApiState {
  return {
    incoming: [],
    incomingFailure: null,
    gone: new Set(),
    streams: {},
    pages: {},
    pageFailure: null,
    revokedStreams: new Set(),
    shares: [],
    aiOptouts: [],
    aiOptoutsFailure: null,
    aiOptoutsGone: new Set(),
    audit: [],
    auditFailure: null,
    auditExportTruncated: false,
    revokeGone: new Set(),
    ...overrides,
  };
}

function json(status: number, body: unknown): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": status >= 400 ? "application/problem+json" : "application/json" },
  });
}

const problem = (status: number, code: string) =>
  json(status, { type: "x", title: code, status, code, retryable: false });

const OPTOUT_PATTERN_RE = /^[A-Za-z0-9+._() -]+\*?$/;
export const FAKE_OPTOUT_CAP = 3;

/** Match key like the server: lowercase alphanumerics, trailing `*` kept. */
const normalizeOptout = (pattern: string) => pattern.toLowerCase().replace(/[^a-z0-9*+]/g, "");

const problemWithErrors = (
  status: number,
  code: string,
  detail: string,
  errors: { path: string; message: string }[],
) => json(status, { type: "x", title: code, status, code, detail, retryable: false, errors });

/** In-memory `/v1/ai-optouts` following the contract: 201, 400 (+ cap), 409 duplicate, 404. */
function handleAiOptouts(
  state: FakeApiState,
  path: string,
  method: string,
  init: RequestInit | undefined,
): Response {
  if (path === "/v1/ai-optouts" && method === "GET") {
    return state.aiOptoutsFailure
      ? problem(state.aiOptoutsFailure, "internal_error")
      : json(200, { optouts: state.aiOptouts });
  }
  if (path === "/v1/ai-optouts" && method === "POST") {
    const { pattern } = JSON.parse(String(init?.body ?? "{}")) as { pattern?: string };
    if (typeof pattern !== "string" || pattern.length > 65 || !OPTOUT_PATTERN_RE.test(pattern)) {
      return problemWithErrors(400, "invalid_request", "Invalid request body", [
        { path: "pattern", message: "Pattern has invalid characters or length" },
      ]);
    }
    const normalized = normalizeOptout(pattern);
    if (state.aiOptouts.some((o) => o.normalized === normalized)) {
      return problemWithErrors(409, "conflict", "Opt-out pattern already exists", [
        { path: "pattern", message: "Opt-out pattern already exists" },
      ]);
    }
    if (state.aiOptouts.length >= FAKE_OPTOUT_CAP) {
      const message = `At most ${FAKE_OPTOUT_CAP} AI opt-outs per owner`;
      return problemWithErrors(400, "ai_optout_limit", message, [{ path: "pattern", message }]);
    }
    const created: AiOptout = {
      id: `optout-${normalized}`,
      pattern,
      normalized,
      created_at: "2026-12-09T12:00:00.000Z",
    };
    state.aiOptouts = [created, ...state.aiOptouts];
    return json(201, created);
  }
  const id = path.split("/").pop() ?? "";
  if (method === "DELETE") {
    const exists = state.aiOptouts.some((o) => o.id === id) && !state.aiOptoutsGone.has(id);
    if (!exists) return problem(404, "not_found");
    state.aiOptouts = state.aiOptouts.filter((o) => o.id !== id);
    return json(204, null);
  }
  return problem(404, "not_found");
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTOR_TYPES = ["owner_session", "pat", "device", "grantee"];

/** Contract validation for the audit list/export query: every problem is a 400 with a path. */
function auditQueryErrors(url: URL, isExport: boolean): { path: string; message: string }[] {
  const errors: { path: string; message: string }[] = [];
  const q = url.searchParams;
  for (const value of q.getAll("actor_type")) {
    if (!ACTOR_TYPES.includes(value)) {
      errors.push({ path: "actor_type", message: `must be one of ${ACTOR_TYPES.join(", ")}` });
      break;
    }
  }
  if (q.getAll("stream_id").some((value) => !UUID_RE.test(value))) {
    errors.push({ path: "stream_id", message: "must be a UUID" });
  }
  const from = q.get("from");
  const to = q.get("to");
  if (from && Number.isNaN(Date.parse(from)))
    errors.push({ path: "from", message: "must be RFC 3339" });
  if (to && Number.isNaN(Date.parse(to))) errors.push({ path: "to", message: "must be RFC 3339" });
  if (from && to && Date.parse(from) >= Date.parse(to)) {
    errors.push({ path: "from", message: "must be strictly before to" });
  }
  if (!isExport) {
    const limit = q.get("limit");
    if (limit !== null && !(Number(limit) >= 1 && Number(limit) <= 200)) {
      errors.push({ path: "limit", message: "must be between 1 and 200" });
    }
    const cursor = q.get("cursor");
    if (cursor !== null && !/^c\d+$/.test(cursor)) {
      errors.push({ path: "cursor", message: "is not a valid cursor" });
    }
  } else if (q.get("format") && !["csv", "json"].includes(q.get("format") as string)) {
    errors.push({ path: "format", message: "must be csv or json" });
  }
  return errors;
}

function matchesAudit(entry: AuditEntry, q: URLSearchParams): boolean {
  const actions = q.getAll("action");
  const actors = q.getAll("actor_type");
  const streams = q.getAll("stream_id");
  const from = q.get("from");
  const to = q.get("to");
  const at = Date.parse(entry.occurred_at);
  return (
    (actions.length === 0 || actions.includes(entry.action)) &&
    (actors.length === 0 || actors.includes(entry.actor_type)) &&
    (streams.length === 0 || (entry.stream_id != null && streams.includes(entry.stream_id))) &&
    (!from || at >= Date.parse(from)) &&
    (!to || at < Date.parse(to))
  );
}

/** `/v1/audit` (keyset-style `c<offset>` cursors) and `/v1/audit/export` (CSV or NDJSON). */
function handleAudit(state: FakeApiState, url: URL, isExport: boolean): Response {
  if (state.auditFailure) return problem(state.auditFailure, "internal_error");
  const errors = auditQueryErrors(url, isExport);
  if (errors.length > 0) {
    return problemWithErrors(400, "invalid_request", "Invalid query parameters", errors);
  }
  const rows = state.audit.filter((entry) => matchesAudit(entry, url.searchParams));
  if (isExport) {
    const format = url.searchParams.get("format") ?? "csv";
    const body =
      format === "json"
        ? rows.map((row) => JSON.stringify(row)).join("\n")
        : [
            "id,occurred_at,actor_type,action",
            ...rows.map((r) => `${r.id},${r.occurred_at},${r.actor_type},${r.action}`),
          ].join("\n");
    return new Response(body, {
      status: 200,
      headers: {
        "content-type":
          format === "json" ? "application/x-ndjson; charset=utf-8" : "text/csv; charset=utf-8",
        "x-audit-export-truncated": state.auditExportTruncated ? "true" : "false",
        "x-audit-export-max-rows": "50000",
      },
    });
  }
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const offset = Number((url.searchParams.get("cursor") ?? "c0").slice(1));
  const page = rows.slice(offset, offset + limit);
  return json(200, {
    entries: page,
    next_cursor: offset + limit < rows.length ? `c${offset + limit}` : null,
  });
}

/**
 * One mock for the whole file: the route client is a module singleton that keeps the `fetch` it
 * saw first, so every install must reuse the same function.
 */
const fetchMock = vi.fn<typeof fetch>();

/**
 * Stub `fetch` with a small in-memory server speaking the contract's grantee endpoints, so the
 * real client, route client and router run unmodified. Returns the mock for call assertions.
 */
export function installFakeApi(state: FakeApiState) {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname;
    const method = (init?.method ?? "GET").toUpperCase();

    if (path === "/v1/auth/me") return json(200, ME);
    if (path === "/v1/audit" || path === "/v1/audit/export") {
      return handleAudit(state, url, path === "/v1/audit/export");
    }
    const revoke = path.match(/^\/v1\/(?:tokens|streams\/[^/]+\/shares)\/([^/]+)$/);
    if (revoke && method === "DELETE") {
      return state.revokeGone.has(revoke[1] as string)
        ? problem(404, "not_found")
        : json(204, null);
    }
    if (path === "/v1/ai-optouts" || path.startsWith("/v1/ai-optouts/")) {
      return handleAiOptouts(state, path, method, init);
    }
    if (path === "/v1/shares/incoming") {
      return state.incomingFailure
        ? problem(state.incomingFailure, "internal_error")
        : json(200, { shares: state.incoming });
    }
    const share = path.match(/^\/v1\/shares\/([^/]+)(?:\/(accept|decline))?$/);
    if (share) {
      const [, id, action] = share as [string, string, string | undefined];
      const index = state.incoming.findIndex((s) => s.id === id);
      if (index < 0 || state.gone.has(id)) return problem(404, "not_found");
      const current = state.incoming[index] as IncomingShare;
      // Contract: accept/decline need a pending invite, leave needs an active share; anything
      // else (expired, ended, foreign, unknown) is the same 404.
      if (action === "accept" && current.status === "pending") {
        const accepted = {
          ...current,
          status: "active" as const,
          accepted_at: "2026-12-09T08:00:00.000Z",
        };
        state.incoming[index] = accepted;
        return json(200, accepted);
      }
      if (action === "decline" && current.status === "pending") {
        state.incoming.splice(index, 1);
        return json(200, { ...current, status: "declined" });
      }
      if (!action && method === "DELETE" && current.status === "active") {
        state.incoming.splice(index, 1);
        return json(204, null);
      }
      return problem(404, "not_found");
    }
    if (path === "/v1/streams")
      return json(200, { streams: Object.values(state.streams), limit: 200 });
    const stream = path.match(/^\/v1\/streams\/([^/]+)(\/messages|\/shares)?$/);
    if (stream) {
      const [, id, sub] = stream as [string, string, string | undefined];
      if (state.revokedStreams.has(id) || !state.streams[id]) return problem(404, "not_found");
      if (sub === "/messages") {
        const cursor = url.searchParams.get("cursor") ?? "";
        if (cursor && state.pageFailure) return problem(state.pageFailure, "internal_error");
        const page = state.pages[cursor];
        return page ? json(200, page) : problem(404, "not_found");
      }
      if (sub === "/shares") return json(200, { shares: state.shares });
      return json(200, state.streams[id]);
    }
    return problem(404, "not_found");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export const requestedPaths = (fetchMock: ReturnType<typeof installFakeApi>) =>
  fetchMock.mock.calls.map(([input, init]) => {
    const url = new URL(String(input), "http://localhost");
    return `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}${url.search}`;
  });
