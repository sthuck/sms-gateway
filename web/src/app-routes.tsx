import { Navigate, redirect, type RouteObject } from "react-router-dom";
import { routeApi } from "./api/route-client";
import { RequireAuth } from "./auth/RequireAuth";
import { takeReturnPath } from "./auth/return-path";
import { AppLayout } from "./layout/AppLayout";
import { Root, RootFallback } from "./layout/Root";
import { DevicesPage } from "./pages/DevicesPage";
import { HomePage } from "./pages/HomePage";
import { InboxPage } from "./pages/InboxPage";
import { LoginPage } from "./pages/LoginPage";
import { MessageDetailPage } from "./pages/MessageDetailPage";
import { PairingPage } from "./pages/PairingPage";
import { TokensPage } from "./pages/TokensPage";
import { streamRoutes } from "./streams/routes";

/** After the OIDC round trip lands on `/`, continue to the page the user originally wanted. */
function resumeAfterLogin() {
  const path = takeReturnPath();
  return path ? redirect(path) : null;
}

export const appRoutes: RouteObject[] = [
  {
    element: <Root />,
    hydrateFallbackElement: <RootFallback />,
    children: [
      { path: "/login", element: <LoginPage /> },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <AppLayout />,
            children: [
              { index: true, loader: resumeAfterLogin, element: <HomePage /> },
              { path: "inbox", element: <InboxPage /> },
              { path: "inbox/:messageId", element: <MessageDetailPage /> },
              { path: "devices", element: <DevicesPage /> },
              { path: "devices/pair", element: <PairingPage /> },
              { path: "tokens", element: <TokensPage /> },
              ...streamRoutes(routeApi),
            ],
          },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
];
