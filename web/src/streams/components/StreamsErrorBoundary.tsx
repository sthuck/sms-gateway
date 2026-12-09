import { Link, useRouteError } from "react-router-dom";
import { ApiError } from "../../api/client";
import { failureMessage } from "../failure";
import { SessionNotice } from "./SessionNotice";

function describe(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) return "Stream not found.";
  return failureMessage(error) ?? "Something went wrong.";
}

export function StreamsErrorBoundary() {
  const error = useRouteError();
  if (error instanceof ApiError && error.status === 401) {
    return <SessionNotice mfaRequired={error.code === "mfa_required"} />;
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
