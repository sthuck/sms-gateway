import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";

type Props = { mfaRequired: boolean };

/**
 * Shown when a streams loader gets a 401 that did not already redirect to login (for example
 * `mfa_required`, or a 401 that arrived before the auth provider mounted). Retry re-checks the
 * session, which sends an anonymous user to login, then reruns the route loaders.
 */
export function SessionNotice({ mfaRequired }: Props) {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const retry = async () => {
    // An anonymous result has already redirected to login; navigating back would undo that.
    if ((await refresh()) !== "authenticated") return;
    // Revalidation skips loaders below an error boundary; navigating to the same URL reruns them.
    await navigate(`${location.pathname}${location.search}`, { replace: true });
  };

  return (
    <main className="page">
      <h1>Streams</h1>
      <p className="banner banner-warn" role="alert">
        {mfaRequired
          ? "Multi-factor authentication is required to continue."
          : "Your session could not be verified."}
      </p>
      <p>
        <button type="button" className="btn btn-primary" onClick={() => void retry()}>
          Retry
        </button>{" "}
        <Link to="/login">Go to sign in</Link>
      </p>
    </main>
  );
}
