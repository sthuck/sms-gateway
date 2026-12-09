import type { StreamActionFailure } from "../loaders";

/** A 404 here is uniform (expired, withdrawn or unknown), so it gets a friendly message. */
export function IncomingActionError({ failure }: { failure: StreamActionFailure }) {
  return (
    <p className="field-error" role="alert">
      {failure.status === 404
        ? "This invite is no longer available. Refresh to see your current shares."
        : failure.error}
    </p>
  );
}
