import { Link, Outlet, useRouteLoaderData } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import type { PendingInvitesData } from "../streams/incoming-loaders";
import { APP_LAYOUT_ROUTE_ID } from "./route-ids";
import { SharedWithMeLink } from "./SharedWithMeLink";

export function AppLayout() {
  const { user, logout } = useAuth();
  // Only present when sharing is enabled: the layout route has no loader otherwise.
  const invites = useRouteLoaderData(APP_LAYOUT_ROUTE_ID) as PendingInvitesData | undefined;

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">
          SMS Gateway
        </Link>
        <nav className="nav" aria-label="Main">
          <Link to="/inbox">Inbox</Link>
          <Link to="/streams">Streams</Link>
          {invites ? <SharedWithMeLink pendingInvites={invites.pendingInvites} /> : null}
          <Link to="/devices">Devices</Link>
          <Link to="/tokens">Tokens</Link>
          <Link to="/settings/ai-optouts">AI opt-outs</Link>
          <Link to="/devices/pair">Add device</Link>
        </nav>
        <div className="topbar-end">
          {user ? <span className="user-email">{user.email}</span> : null}
          <button type="button" className="btn btn-text" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </header>
      <Outlet />
    </div>
  );
}
