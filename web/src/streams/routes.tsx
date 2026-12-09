import type { RouteObject, ShouldRevalidateFunction } from "react-router-dom";
import type { ApiClient } from "../api/client";
import { StreamBuilderPage } from "../pages/StreamBuilderPage";
import { StreamDetailPage } from "../pages/StreamDetailPage";
import { StreamsListPage } from "../pages/StreamsListPage";
import { StreamsErrorBoundary } from "./components/StreamsErrorBoundary";
import {
  createStreamAction,
  deleteStreamAction,
  patchStreamAction,
  streamBuilderLoader,
  streamDetailLoader,
  streamMessagesLoader,
  streamsListLoader,
  streamStatusLoader,
} from "./loaders";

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
export function streamRoutes(api: Client): RouteObject[] {
  return [
    {
      path: "streams",
      errorElement: <StreamsErrorBoundary />,
      children: [
        { index: true, loader: streamsListLoader(api), element: <StreamsListPage /> },
        {
          path: "new",
          loader: streamBuilderLoader(api),
          action: createStreamAction(api),
          shouldRevalidate: skipRevalidateAfterSubmit,
          element: <StreamBuilderPage />,
        },
        {
          path: ":streamId",
          loader: streamDetailLoader(api),
          action: deleteStreamAction(api),
          element: <StreamDetailPage />,
        },
        {
          path: ":streamId/edit",
          loader: streamBuilderLoader(api),
          action: patchStreamAction(api),
          shouldRevalidate: skipRevalidateAfterSubmit,
          element: <StreamBuilderPage />,
        },
        { path: ":streamId/messages", loader: streamMessagesLoader(api) },
        { path: ":streamId/status", loader: streamStatusLoader(api) },
      ],
    },
  ];
}
