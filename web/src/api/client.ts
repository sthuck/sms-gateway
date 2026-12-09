import { apiUrl, config } from "../config";
import { readCookie } from "./cookies";
import type { ProblemBody } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly problem: ProblemBody | null;
  readonly retryable: boolean;

  constructor(status: number, message: string, problem: ProblemBody | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
    this.code = problem?.code;
    this.retryable = problem?.retryable ?? false;
  }
}

export type RequestOptions = {
  /** Abort the underlying fetch, e.g. when a newer request supersedes this one. */
  signal?: AbortSignal;
};

export type ApiClientOptions = {
  /** Called on 401 unauthorized (not mfa_required). Default: navigate to /login. */
  onUnauthorized?: () => void;
  getCsrfToken?: () => string | null;
  fetchImpl?: typeof fetch;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function createApiClient(options: ApiClientOptions = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const getCsrf = options.getCsrfToken ?? (() => readCookie(config.csrfCookieName));

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (!SAFE_METHODS.has(method.toUpperCase())) {
      const csrf = getCsrf();
      if (csrf) {
        headers["X-CSRF-Token"] = csrf;
      }
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
    }

    const response = await fetchImpl(apiUrl(path), {
      method,
      credentials: "include",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });

    if (response.status === 204) {
      return undefined as T;
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    if (response.status === 201 || response.headers.get("content-type")?.includes("json")) {
      return (await response.json()) as T;
    }

    return undefined as T;
  }

  async function toApiError(response: Response): Promise<ApiError> {
    const problem = await readProblem(response);
    const message = problem?.detail ?? problem?.title ?? `Request failed (${response.status})`;
    if (response.status === 401 && problem?.code !== "mfa_required") {
      options.onUnauthorized?.();
    }
    return new ApiError(response.status, message, problem);
  }

  /**
   * GET a non-JSON body (a file export) with the session cookie. Response headers come back
   * too, because exports report truncation in them.
   */
  async function getBlob(
    path: string,
    requestOptions?: RequestOptions,
  ): Promise<{ blob: Blob; headers: Headers }> {
    const response = await fetchImpl(apiUrl(path), {
      method: "GET",
      credentials: "include",
      headers: { Accept: "*/*" },
      ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
    });
    if (!response.ok) throw await toApiError(response);
    return { blob: await response.blob(), headers: response.headers };
  }

  return {
    getBlob,
    get: <T>(path: string, options?: RequestOptions) =>
      request<T>("GET", path, undefined, options?.signal),
    post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
      request<T>("POST", path, body, options?.signal),
    patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
      request<T>("PATCH", path, body, options?.signal),
    delete: <T>(path: string, options?: RequestOptions) =>
      request<T>("DELETE", path, undefined, options?.signal),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

async function readProblem(response: Response): Promise<ProblemBody | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("json")) return null;
  try {
    return (await response.json()) as ProblemBody;
  } catch {
    return null;
  }
}

/** Full-page navigation into the backend OIDC login (sets OAuth state cookie). */
export function startLoginRedirect(): void {
  window.location.assign(apiUrl("/v1/auth/login"));
}
