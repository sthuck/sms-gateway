import { Link, useRouteError } from "react-router-dom";
import { ApiError } from "../../api/client";
import { failureMessage } from "../failure";
import { SessionNotice } from "./SessionNotice";
import { StreamUnavailable } from "./StreamUnavailable";

function describe(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) return "Stream not found.";
  return failureMessage(error) ?? "Something went wrong.";
}

/** With sharing on, a 404 may be a revoked or expired share, so it gets the friendly state. */
export function StreamsErrorBoundary({ sharingEnabled = false }: { sharingEnabled?: boolean }) {
  const error = useRouteError();
  if (error instanceof ApiError && error.status === 401) {
    return <SessionNotice mfaRequired={error.code === "mfa_required"} />;
  }
  if (sharingEnabled && error instanceof ApiError && error.status === 404) {
    return (
      <main className="page">
        <StreamUnavailable />
      </main>
    );
  }
  return (
    <main className="page">
      <h1>Streams</h1>
      <p className="banner banner-error" role="alert">
        {describe(error)}
      </p>
      <p>
        <Link to="/streams">Back to streams</Link>
      </p>
    </main>
  );
}
