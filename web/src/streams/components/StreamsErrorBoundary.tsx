import { Link, useRouteError } from "react-router-dom";
import { ApiError } from "../../api/client";
import { failureMessage } from "../failure";
import { SessionNotice } from "./SessionNotice";
import { StreamUnavailable } from "./StreamUnavailable";

function describe(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) return "Stream not found.";
  return failureMessage(error) ?? "Something went wrong.";
}

/**
 * `shareAware` is only set for the stream detail route: with sharing on, a 404 there may be a
 * revoked or expired share, so it gets text that fits both. Every other route (edit, new, list)
 * is for owned streams, where a 404 is just "not found".
 */
export function StreamsErrorBoundary({ shareAware = false }: { shareAware?: boolean }) {
  const error = useRouteError();
  if (error instanceof ApiError && error.status === 401) {
    return <SessionNotice mfaRequired={error.code === "mfa_required"} />;
  }
  if (shareAware && error instanceof ApiError && error.status === 404) {
    return (
      <main className="page">
        <StreamUnavailable variant="unknown" />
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
