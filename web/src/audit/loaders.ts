import type { LoaderFunctionArgs } from "react-router-dom";
import { ApiError, type ApiClient } from "../api/client";
import type { AuditEntryList, ProblemFieldError } from "../api/types";
import { failureMessage, isUnauthorized } from "../streams/failure";
import { runMutation } from "../streams/loaders";
import { listAudit, revokeShare, revokeToken } from "./api";
import { filtersFromSearch, type AuditFilters } from "./filters";

type Client = Pick<ApiClient, "get" | "delete" | "getBlob">;

export type AuditFailure = {
  ok: false;
  message: string;
  status: number | null;
  /** Field errors from a `400`, mapped to the filter inputs by `path`. */
  errors: ProblemFieldError[];
};

export type AuditResult = { ok: true; data: AuditEntryList } | AuditFailure;

export type AuditData = { filters: AuditFilters; result: AuditResult };

export const AUDIT_ROUTE = "/audit";
export const AUDIT_MORE_ROUTE = "/audit/more";

/** Everything except 401 becomes data, so a bad filter or a blip shows inline, not as an error page. */
async function settleAudit(read: () => Promise<AuditEntryList>): Promise<AuditResult> {
  try {
    return { ok: true, data: await read() };
  } catch (error) {
    const message = isUnauthorized(error) ? null : failureMessage(error);
    if (message === null) throw error;
    return {
      ok: false,
      message,
      status: error instanceof ApiError ? error.status : null,
      errors: error instanceof ApiError ? (error.problem?.errors ?? []) : [],
    };
  }
}

export const auditLoader =
  (api: Client) =>
  async ({ request }: LoaderFunctionArgs): Promise<AuditData> => {
    const filters = filtersFromSearch(new URL(request.url).searchParams);
    return {
      filters,
      result: await settleAudit(() =>
        listAudit(api, filters, undefined, { signal: request.signal }),
      ),
    };
  };

/** Resource route behind "Load more": the next page for the same filters. */
export const auditMoreLoader =
  (api: Client) =>
  ({ request }: LoaderFunctionArgs): Promise<AuditResult> => {
    const search = new URL(request.url).searchParams;
    const cursor = search.get("cursor") ?? undefined;
    return settleAudit(() => listAudit(api, filtersFromSearch(search), cursor));
  };

export type RevokeTarget =
  { kind: "token"; id: string } | { kind: "share"; streamId: string; id: string };

export type RevokeDone = { revoked: true };

export function isRevokeDone(data: unknown): data is RevokeDone {
  return typeof data === "object" && data !== null && "revoked" in data;
}

/**
 * One-click revoke from an audit row, for personal access tokens and stream shares only.
 * Both existing endpoints are idempotent; a 404 comes back as a failure with `status` 404.
 */
export const revokeAuditTargetAction =
  (api: Client) =>
  ({ request }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<RevokeDone> => {
      const target = (await request.json()) as RevokeTarget;
      if (target.kind === "token") await revokeToken(api, target.id);
      else await revokeShare(api, target.streamId, target.id);
      return { revoked: true };
    });
