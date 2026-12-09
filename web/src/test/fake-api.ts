import { vi } from "vitest";
import type { AnyStream, IncomingShare, StreamMessageList, StreamShare } from "../api/types";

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
