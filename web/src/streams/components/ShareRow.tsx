import { useFetcher } from "react-router-dom";
import type { StreamShare } from "../../api/types";
import type { StreamActionFailure } from "../loaders";
import { isRevokeSucceeded, revokeActionPath, type RevokeSucceeded } from "../share-actions";
import { canRevokeShare, displayShareStatus } from "../shares";
import { ShareStatusBadge } from "./ShareStatusBadge";

type Props = { share: StreamShare; streamName: string; now: number };

function confirmMessage(share: StreamShare, streamName: string, status: string): string {
  return status === "pending"
    ? `Cancel the invite for ${share.invitee_email} to "${streamName}"?`
    : `Revoke ${share.invitee_email}'s access to "${streamName}"? They lose access immediately.`;
}

export function ShareRow({ share, streamName, now }: Props) {
  const fetcher = useFetcher<RevokeSucceeded | StreamActionFailure>();
  const status = displayShareStatus(share, now);
  const revoking = fetcher.state !== "idle";
  const failure = fetcher.data && !isRevokeSucceeded(fetcher.data) ? fetcher.data : null;

  const onRevoke = () => {
    if (!window.confirm(confirmMessage(share, streamName, status))) return;
    fetcher.submit(
      { intent: "revoke" },
      {
        method: "delete",
        encType: "application/json",
        action: revokeActionPath(share.stream_id, share.id),
      },
    );
  };

  return (
    <tr>
      <td data-label="Email">{share.invitee_email}</td>
      <td data-label="Status">
        <ShareStatusBadge status={status} />
      </td>
      <td data-label="Last viewed">
        {share.last_read_at ? new Date(share.last_read_at).toLocaleString() : "Never"}
      </td>
      <td data-label="Actions">
        {canRevokeShare(status) ? (
          <button
            type="button"
            className="btn btn-danger"
            aria-label={`${status === "pending" ? "Cancel invite for" : "Revoke"} ${share.invitee_email}`}
            disabled={revoking}
            onClick={onRevoke}
          >
            {status === "pending" ? "Cancel invite" : "Revoke"}
          </button>
        ) : null}
        {failure ? (
          <p className="field-error" role="alert">
            {failure.error}
          </p>
        ) : null}
        {isRevokeSucceeded(fetcher.data) ? (
          <span className="sr-only" role="status">
            Access revoked for {share.invitee_email}
          </span>
        ) : null}
      </td>
    </tr>
  );
}
