import { redirect, type RouteObject, type ShouldRevalidateFunction } from "react-router-dom";
import type { ApiClient } from "../api/client";
import { config } from "../config";
import { StreamBuilderPage } from "../pages/StreamBuilderPage";
import { StreamDetailPage } from "../pages/StreamDetailPage";
import { StreamsListPage } from "../pages/StreamsListPage";
import { StreamsErrorBoundary } from "./components/StreamsErrorBoundary";
import {
  createStreamAction,
  deleteStreamAction,
  patchStreamAction,
  streamBuilderLoader,
  type StreamLoaderOptions,
  streamDetailLoader,
  streamMessagesLoader,
  streamsListLoader,
  streamStatusLoader,
} from "./loaders";
import { inviteShareAction, revokeShareAction } from "./share-actions";

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

/**
 * A failed save returns field errors as action data. Re-running the builder loader (stream,
 * devices, preview POST) just to show them would be wasted work; success redirects away.
 */
const skipRevalidateAfterSubmit: ShouldRevalidateFunction = ({
  formMethod,
  defaultShouldRevalidate,
}) => (formMethod ? false : defaultShouldRevalidate);

/** Streams routes; loaders and actions close over `api` because they run outside React. */
export function streamRoutes(
  api: Client,
  options: StreamLoaderOptions = { sharingEnabled: config.streamSharingEnabled },
): RouteObject[] {
  return [
    {
      path: "streams",
      errorElement: <StreamsErrorBoundary />,
      children: [
        { index: true, loader: streamsListLoader(api, options), element: <StreamsListPage /> },
        {
          path: "new",
          loader: streamBuilderLoader(api, options),
          action: createStreamAction(api),
          shouldRevalidate: skipRevalidateAfterSubmit,
          element: <StreamBuilderPage />,
        },
        {
          path: ":streamId",
          errorElement: <StreamsErrorBoundary shareAware={options.sharingEnabled} />,
          loader: streamDetailLoader(api, options),
          action: deleteStreamAction(api),
          element: <StreamDetailPage />,
        },
        {
          path: ":streamId/edit",
          loader: streamBuilderLoader(api, options),
          action: patchStreamAction(api),
          shouldRevalidate: skipRevalidateAfterSubmit,
          element: <StreamBuilderPage />,
        },
        { path: ":streamId/messages", loader: streamMessagesLoader(api) },
        ...(options.sharingEnabled ? shareRoutes(api) : []),
        { path: ":streamId/status", loader: streamStatusLoader(api) },
      ],
    },
  ];
}

/** Action-only routes for fetchers; a direct visit just returns to the stream page. */
function shareRoutes(api: Client): RouteObject[] {
  const backToStream = ({ params }: { params: { streamId?: string } }) =>
    redirect(`/streams/${params.streamId ?? ""}`);
  return [
    { path: ":streamId/shares", action: inviteShareAction(api), loader: backToStream },
    { path: ":streamId/shares/:shareId", action: revokeShareAction(api), loader: backToStream },
  ];
}
