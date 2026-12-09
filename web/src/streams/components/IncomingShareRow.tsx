import { Link, useFetcher } from "react-router-dom";
import type { IncomingShare } from "../../api/types";
import { incomingActionPath, isIncomingDone, type IncomingActionDone } from "../incoming-loaders";
import { ownerLabel } from "../incoming";
import type { StreamActionFailure } from "../loaders";
import { IncomingActionError } from "./IncomingActionError";

/** An accepted share: open the read-only stream, or leave it. */
export function IncomingShareRow({ share }: { share: IncomingShare }) {
  const fetcher = useFetcher<IncomingActionDone | StreamActionFailure>();
  const leaving = fetcher.state !== "idle";
  const failure = fetcher.data && !isIncomingDone(fetcher.data) ? fetcher.data : null;

  const onLeave = () => {
    const message = `Leave "${share.stream_name}"? You lose access until ${ownerLabel(share.owner)} invites you again.`;
    if (!window.confirm(message)) return;
    fetcher.submit(
      { intent: "leave" },
      { method: "delete", encType: "application/json", action: incomingActionPath(share.id) },
    );
  };

  return (
    <li className="incoming-row">
      <div className="incoming-info">
        <strong>{share.stream_name}</strong>
        <span className="hint">Shared by {ownerLabel(share.owner)}</span>
      </div>
      <div className="incoming-actions">
        <Link
          className="btn btn-primary"
          to={`/streams/${share.stream_id}`}
          aria-label={`Open ${share.stream_name}`}
        >
          Open
        </Link>
        <button
          type="button"
          className="btn btn-danger"
          aria-label={`Leave ${share.stream_name}`}
          disabled={leaving}
          onClick={onLeave}
        >
          {leaving ? "Leaving…" : "Leave"}
        </button>
      </div>
      {failure ? <IncomingActionError failure={failure} /> : null}
    </li>
  );
}
