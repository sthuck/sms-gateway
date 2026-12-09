import { Navigate, redirect, type RouteObject } from "react-router-dom";
import { routeApi } from "./api/route-client";
import { RequireAuth } from "./auth/RequireAuth";
import { takeReturnPath } from "./auth/return-path";
import { config } from "./config";
import { AppLayout } from "./layout/AppLayout";
import { Root, RootFallback } from "./layout/Root";
import { APP_LAYOUT_ROUTE_ID } from "./layout/route-ids";
import { DevicesPage } from "./pages/DevicesPage";
import { HomePage } from "./pages/HomePage";
import { InboxPage } from "./pages/InboxPage";
import { LoginPage } from "./pages/LoginPage";
import { MessageDetailPage } from "./pages/MessageDetailPage";
import { PairingPage } from "./pages/PairingPage";
import { ApiDocsPage } from "./pages/ApiDocsPage";
import { TokensPage } from "./pages/TokensPage";
import { pendingInvitesLoader } from "./streams/incoming-loaders";
import { sharedWithMeRoutes } from "./streams/shared-routes";
import { aiOptoutRoutes } from "./ai-optouts/routes";
import { auditRoutes } from "./audit/routes";
import { streamRoutes } from "./streams/routes";

/** After the OIDC round trip lands on `/`, continue to the page the user originally wanted. */
function resumeAfterLogin() {
  const path = takeReturnPath();
  return path ? redirect(path) : null;
}

export type AppRouteOptions = { sharingEnabled: boolean; aiEnabled: boolean };

/**
 * Sharing routes, the nav badge loader and shared streams only exist when `sharingEnabled`; the
 * AI opt-out nav link and route only exist when `aiEnabled`.
 */
export function createAppRoutes(options: AppRouteOptions): RouteObject[] {
  return [
    {
      element: <Root />,
      hydrateFallbackElement: <RootFallback />,
      children: [
        { path: "/login", element: <LoginPage /> },
        {
          element: <RequireAuth />,
          children: [
            {
              id: APP_LAYOUT_ROUTE_ID,
              element: <AppLayout aiOptouts={options.aiEnabled} />,
              ...(options.sharingEnabled ? { loader: pendingInvitesLoader(routeApi) } : {}),
              children: [
                { index: true, loader: resumeAfterLogin, element: <HomePage /> },
                { path: "inbox", element: <InboxPage /> },
                { path: "inbox/:messageId", element: <MessageDetailPage /> },
                { path: "devices", element: <DevicesPage /> },
                { path: "devices/pair", element: <PairingPage /> },
                { path: "tokens", element: <TokensPage /> },
                { path: "docs", element: <ApiDocsPage /> },
                ...streamRoutes(routeApi, options),
                ...(options.aiEnabled ? aiOptoutRoutes(routeApi) : []),
                ...auditRoutes(routeApi),
                ...(options.sharingEnabled ? sharedWithMeRoutes(routeApi) : []),
              ],
            },
          ],
        },
        { path: "*", element: <Navigate to="/" replace /> },
      ],
    },
  ];
}

export const appRoutes = createAppRoutes({
  sharingEnabled: config.streamSharingEnabled,
  aiEnabled: config.aiEnabled,
});
