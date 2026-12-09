import { useRevalidator } from "react-router-dom";
import type { AuditFailure } from "../loaders";

/** A 400 points at the filter inputs; anything else (403, 5xx, network) offers a retry. */
export function AuditFailureNotice({ failure }: { failure: AuditFailure }) {
  const revalidator = useRevalidator();
  const invalidFilters = failure.status === 400;
  return (
    <div>
      <p className="banner banner-error" role="alert">
        {invalidFilters
          ? `Fix the highlighted filters: ${failure.message}`
          : `Could not load the audit log: ${failure.message}`}
      </p>
      {invalidFilters ? null : (
        <button
          type="button"
          className="btn"
          disabled={revalidator.state !== "idle"}
          onClick={() => void revalidator.revalidate()}
        >
          Try again
        </button>
      )}
    </div>
  );
}
