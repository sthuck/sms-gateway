import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import type { StreamLoaderOptions } from "../streams/loaders";
import { streamRoutes } from "../streams/routes";
import type { MockApi } from "./streams-fixtures";

/** Render the streams routes in a data router with the given mock API as loader and hook client. */
export function renderStreams(api: MockApi, initialEntry: string, options?: StreamLoaderOptions) {
  const router = createMemoryRouter(
    [
      {
        hydrateFallbackElement: <p>Loading…</p>,
        children: [{ path: "/", element: <p>home</p> }, ...streamRoutes(api, options)],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  const view = render(<RouterProvider router={router} />);
  return { router, ...view };
}
