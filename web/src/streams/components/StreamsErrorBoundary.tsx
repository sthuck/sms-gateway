import { Link, useRouteError } from "react-router-dom";
import { ApiError } from "../../api/client";

function describe(error: unknown): string {
  if (error instanceof ApiError) {
    return error.status === 404 ? "Stream not found." : error.message;
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function StreamsErrorBoundary() {
  const error = useRouteError();
  if (error instanceof ApiError && error.status === 401) {
    return (
      <main className="page">
        <p>Checking session…</p>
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
