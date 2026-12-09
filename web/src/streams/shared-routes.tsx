import type { RouteObject } from "react-router-dom";
import type { ApiClient } from "../api/client";
import { SharedWithMePage } from "../pages/SharedWithMePage";
import { StreamsErrorBoundary } from "./components/StreamsErrorBoundary";
import {
  acceptShareAction,
  declineShareAction,
  leaveShareAction,
  sharedWithMeLoader,
} from "./incoming-loaders";

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

/** "Shared with me" page plus the action-only routes its fetchers submit to. */
export function sharedWithMeRoutes(api: Client): RouteObject[] {
  return [
    {
      path: "shared",
      errorElement: <StreamsErrorBoundary sharingEnabled />,
      children: [
        { index: true, loader: sharedWithMeLoader(api), element: <SharedWithMePage /> },
        { path: ":shareId/accept", action: acceptShareAction(api) },
        { path: ":shareId/decline", action: declineShareAction(api) },
        { path: ":shareId", action: leaveShareAction(api) },
      ],
    },
  ];
}
