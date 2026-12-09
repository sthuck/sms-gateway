import type { RouteObject } from "react-router-dom";
import type { ApiClient } from "../api/client";
import { AuditPage } from "../pages/AuditPage";
import { StreamsErrorBoundary } from "../streams/components/StreamsErrorBoundary";
import { auditLoader, auditMoreLoader, revokeAuditTargetAction } from "./loaders";

type Client = Pick<ApiClient, "get" | "delete" | "getBlob">;

export function auditRoutes(api: Client): RouteObject[] {
  return [
    {
      path: "audit",
      loader: auditLoader(api),
      action: revokeAuditTargetAction(api),
      element: <AuditPage />,
      errorElement: <StreamsErrorBoundary />,
    },
    // Resource route for the "Load more" fetcher; reuses the page's filters and a cursor.
    { path: "audit/more", loader: auditMoreLoader(api) },
  ];
}
