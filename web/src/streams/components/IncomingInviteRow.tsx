import { useFetcher } from "react-router-dom";
import type { IncomingShare } from "../../api/types";
import { incomingActionPath, type IncomingActionDone } from "../incoming-loaders";
import { ownerLabel } from "../incoming";
import type { StreamActionFailure } from "../loaders";
import { IncomingActionError } from "./IncomingActionError";

type Result = IncomingActionDone | StreamActionFailure;

/** One pending invite with Accept and Decline; the list refreshes through route revalidation. */
export function IncomingInviteRow({ share }: { share: IncomingShare }) {
  const accept = useFetcher<Result>();
  const decline = useFetcher<Result>();
  const busy = accept.state !== "idle" || decline.state !== "idle";
  const failure = [accept.data, decline.data].find((data) => data && "error" in data);

  const respond = (action: "accept" | "decline") =>
    (action === "accept" ? accept : decline).submit(
      { intent: action },
      {
        method: "post",
        encType: "application/json",
        action: incomingActionPath(share.id, action),
      },
    );

  return (
    <li className="incoming-row">
      <div className="incoming-info">
        <strong>{share.stream_name}</strong>
        <span className="hint">From {ownerLabel(share.owner)}</span>
        <span className="hint">
          Invited {new Date(share.invited_at).toLocaleDateString()} · expires{" "}
          {new Date(share.expires_at).toLocaleDateString()}
        </span>
      </div>
      <div className="incoming-actions">
        <button
          type="button"
          className="btn btn-primary"
          aria-label={`Accept ${share.stream_name} from ${ownerLabel(share.owner)}`}
          disabled={busy}
          onClick={() => respond("accept")}
        >
          {accept.state !== "idle" ? "Accepting…" : "Accept"}
        </button>
        <button
          type="button"
          className="btn"
          aria-label={`Decline ${share.stream_name} from ${ownerLabel(share.owner)}`}
          disabled={busy}
          onClick={() => respond("decline")}
        >
          {decline.state !== "idle" ? "Declining…" : "Decline"}
        </button>
      </div>
      {failure && "error" in failure ? <IncomingActionError failure={failure} /> : null}
    </li>
  );
}
