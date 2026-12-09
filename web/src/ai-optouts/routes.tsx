import type { RouteObject } from "react-router-dom";
import type { ApiClient } from "../api/client";
import { AiOptoutsPage } from "../pages/AiOptoutsPage";
import { StreamsErrorBoundary } from "../streams/components/StreamsErrorBoundary";
import { aiOptoutsLoader, createAiOptoutAction, deleteAiOptoutAction } from "./loaders";

type Client = Pick<ApiClient, "get" | "post" | "delete">;

export function aiOptoutRoutes(api: Client): RouteObject[] {
  return [
    {
      path: "settings/ai-optouts",
      loader: aiOptoutsLoader(api),
      action: createAiOptoutAction(api),
      element: <AiOptoutsPage />,
      errorElement: <StreamsErrorBoundary />,
    },
    // Action-only route the per-row remove fetchers submit to.
    { path: "settings/ai-optouts/:optoutId", action: deleteAiOptoutAction(api) },
  ];
}
