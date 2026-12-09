/**
 * Typed HTTP client for the owner REST API.
 *
 * Used by the MCP transport to probe PAT validity, and by STH-34 tools for
 * stream reads. Never logs Authorization, tokens, or response bodies.
 */

export type GatewayApiClientOptions = {
  /** Absolute API base URL without trailing slash (e.g. http://api:8080). */
  baseUrl: string;
  /** Abort upstream calls after this many milliseconds. */
  timeoutMs: number;
  /** Optional fetch implementation (tests). */
  fetchImpl?: typeof fetch;
};

export type GatewayRequestInit = {
  /** Full `Authorization` header value (`Bearer smsg_pat_…`). */
  authorization: string;
  /**
   * Client IP as seen by MCP (`request.ip` after trustProxy). Forwarded to the
   * API as `X-Forwarded-For` so Fastify `request.ip` reflects the real client
   * when the API trusts this MCP peer (TRUST_PROXY hop count / CIDR).
   */
  clientIp: string;
  signal?: AbortSignal;
};

export type GatewayApiResult<T> =
  { ok: true; status: number; data: T } | { ok: false; status: number; problem: unknown };

export class GatewayApiError extends Error {
  readonly status: number;
  readonly kind: "unauthorized" | "forbidden" | "upstream" | "timeout" | "network";

  constructor(
    kind: GatewayApiError["kind"],
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "GatewayApiError";
    this.kind = kind;
    this.status = options?.status ?? 0;
  }
}

export type StreamListItem = {
  id: string;
  name: string;
  [key: string]: unknown;
};

export type StreamListResponse = {
  streams: StreamListItem[];
  next_cursor: string | null;
};

/**
 * Cheap PAT allow-list probe path. Must stay on OWNER_PAT_READ_ALLOWLIST.
 * STH-73 added streams; limit=1 keeps the payload tiny.
 */
export const PAT_PROBE_PATH = "/v1/streams?limit=1";

export class GatewayApiClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GatewayApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * Probe whether the forwarded PAT is accepted for a PAT-allow-listed read.
   * Throws GatewayApiError; never returns secrets.
   */
  async assertPatAllowed(init: GatewayRequestInit): Promise<void> {
    const result = await this.request("GET", PAT_PROBE_PATH, init);
    if (result.status === 401 || result.status === 403) {
      throw new GatewayApiError("unauthorized", "PAT rejected by API", {
        status: result.status,
      });
    }
    if (result.status >= 500) {
      throw new GatewayApiError("upstream", "API returned a server error", {
        status: result.status,
      });
    }
    if (result.status < 200 || result.status >= 300) {
      throw new GatewayApiError("upstream", `Unexpected API status ${result.status}`, {
        status: result.status,
      });
    }
  }

  /** GET /v1/streams — for STH-34 `list_streams`. */
  async listStreams(
    init: GatewayRequestInit,
    query?: { limit?: number; cursor?: string },
  ): Promise<StreamListResponse> {
    const params = new URLSearchParams();
    if (query?.limit !== undefined) params.set("limit", String(query.limit));
    if (query?.cursor) params.set("cursor", query.cursor);
    const qs = params.toString();
    const path = qs ? `/v1/streams?${qs}` : "/v1/streams";
    return this.requestJson<StreamListResponse>("GET", path, init);
  }

  /** GET /v1/streams/:id — for STH-34. */
  async getStream(init: GatewayRequestInit, streamId: string): Promise<unknown> {
    return this.requestJson<unknown>("GET", `/v1/streams/${encodeURIComponent(streamId)}`, init);
  }

  /** GET /v1/streams/:id/messages — for STH-34. */
  async getStreamMessages(
    init: GatewayRequestInit,
    streamId: string,
    query?: { limit?: number; cursor?: string; order?: string; q?: string },
  ): Promise<unknown> {
    const params = new URLSearchParams();
    if (query?.limit !== undefined) params.set("limit", String(query.limit));
    if (query?.cursor) params.set("cursor", query.cursor);
    if (query?.order) params.set("order", query.order);
    if (query?.q) params.set("q", query.q);
    const qs = params.toString();
    const base = `/v1/streams/${encodeURIComponent(streamId)}/messages`;
    const path = qs ? `${base}?${qs}` : base;
    return this.requestJson<unknown>("GET", path, init);
  }

  private async requestJson<T>(
    method: string,
    pathWithQuery: string,
    init: GatewayRequestInit,
  ): Promise<T> {
    const result = await this.request(method, pathWithQuery, init);
    if (result.status === 401) {
      throw new GatewayApiError("unauthorized", "PAT rejected by API", { status: 401 });
    }
    if (result.status === 403) {
      throw new GatewayApiError("forbidden", "PAT forbidden by API", { status: 403 });
    }
    if (result.status >= 500) {
      throw new GatewayApiError("upstream", "API returned a server error", {
        status: result.status,
      });
    }
    if (result.status < 200 || result.status >= 300) {
      throw new GatewayApiError("upstream", `Unexpected API status ${result.status}`, {
        status: result.status,
      });
    }
    try {
      return JSON.parse(result.bodyText) as T;
    } catch (err) {
      throw new GatewayApiError("upstream", "API returned invalid JSON", {
        status: result.status,
        cause: err,
      });
    }
  }

  private async request(
    method: string,
    pathWithQuery: string,
    init: GatewayRequestInit,
  ): Promise<{ status: number; bodyText: string }> {
    const url = `${this.baseUrl}${pathWithQuery.startsWith("/") ? "" : "/"}${pathWithQuery}`;
    const headers = new Headers({
      accept: "application/json",
      authorization: init.authorization,
      // Fastify trustProxy peels X-Forwarded-For when the immediate peer is trusted.
      "x-forwarded-for": init.clientIp,
    });

    const upstream = AbortSignal.timeout(this.timeoutMs);
    const signal = init.signal !== undefined ? AbortSignal.any([init.signal, upstream]) : upstream;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        signal,
        redirect: "manual",
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw new GatewayApiError("timeout", "API request timed out", { cause: err });
      }
      throw new GatewayApiError("network", "API request failed", { cause: err });
    }

    // Intentionally discard body content from logs; read only for callers that need JSON.
    const bodyText = await response.text();
    return { status: response.status, bodyText };
  }
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}
