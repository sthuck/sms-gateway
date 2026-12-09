import type { ApiClient, RequestOptions } from "../api/client";
import type { AuditEntryList } from "../api/types";
import { auditPath, type AuditFilters } from "./filters";

type Client = Pick<ApiClient, "get" | "delete" | "getBlob">;

export const listAudit = (
  api: Client,
  filters: AuditFilters,
  cursor?: string,
  options?: RequestOptions,
) => api.get<AuditEntryList>(auditPath("/v1/audit", filters, cursor ? { cursor } : {}), options);

export const exportAudit = (api: Client, filters: AuditFilters, format: "csv" | "json") =>
  api.getBlob(auditPath("/v1/audit/export", filters, { format }));

export const revokeToken = (api: Client, tokenId: string) =>
  api.delete<void>(`/v1/tokens/${encodeURIComponent(tokenId)}`);

export const revokeShare = (api: Client, streamId: string, shareId: string) =>
  api.delete<void>(
    `/v1/streams/${encodeURIComponent(streamId)}/shares/${encodeURIComponent(shareId)}`,
  );
