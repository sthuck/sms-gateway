import { Navigate, type RouteObject } from "react-router-dom";
import { routeApi } from "./api/route-client";
import { RequireAuth } from "./auth/RequireAuth";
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
              { index: true, element: <HomePage /> },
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
