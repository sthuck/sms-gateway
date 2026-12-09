import { useFetcher } from "react-router-dom";
import type { AuditEntry } from "../../api/types";
import type { StreamActionFailure } from "../../streams/loaders";
import { AUDIT_ROUTE, isRevokeDone, type RevokeDone } from "../loaders";
import { revokeInfoFor } from "../revoke";

/** Revoke the token or share a row names, after a confirm; a 404 means it is already gone. */
export function AuditRevokeButton({ entry }: { entry: AuditEntry }) {
  const fetcher = useFetcher<RevokeDone | StreamActionFailure>();
  const info = revokeInfoFor(entry);
  if (!info) return null;

  const busy = fetcher.state !== "idle";
  const done = isRevokeDone(fetcher.data);
  const failure = fetcher.data && !done ? (fetcher.data as StreamActionFailure) : null;

  const onRevoke = () => {
    if (!window.confirm(info.confirm)) return;
    fetcher.submit(info.target, {
      method: "delete",
      encType: "application/json",
      action: AUDIT_ROUTE,
    });
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-danger"
        aria-label={`${info.label} (${entry.action})`}
        disabled={busy || done}
        onClick={onRevoke}
      >
        {busy ? "Revoking…" : info.label}
      </button>
      <span role="status" className="hint audit-revoke-note">
        {done ? "Revoked." : null}
        {failure?.status === 404 ? "Already revoked or no longer exists." : null}
      </span>
      {failure && failure.status !== 404 ? (
        <p className="field-error" role="alert">
          {failure.error}
        </p>
      ) : null}
    </>
  );
}
