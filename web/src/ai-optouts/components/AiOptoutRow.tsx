import { useFetcher } from "react-router-dom";
import type { AiOptout } from "../../api/types";
import type { StreamActionFailure } from "../../streams/loaders";
import { isOptoutDeleted, optoutRoute, type OptoutDeleted } from "../loaders";

/** One opt-out with Remove. A 404 (already removed elsewhere) is a friendly note, not an error. */
export function AiOptoutRow({ optout }: { optout: AiOptout }) {
  const fetcher = useFetcher<OptoutDeleted | StreamActionFailure>();
  const removing = fetcher.state !== "idle";
  const failure = fetcher.data && !isOptoutDeleted(fetcher.data) ? fetcher.data : null;

  const onRemove = () => {
    const message = `Remove the opt-out for "${optout.pattern}"? Messages from matching senders may then be sent to AI classification.`;
    if (!window.confirm(message)) return;
    fetcher.submit(
      { intent: "remove" },
      { method: "delete", encType: "application/json", action: optoutRoute(optout.id) },
    );
  };

  return (
    <li className="incoming-row">
      <div className="incoming-info">
        <strong>{optout.pattern}</strong>
        <span className="hint">
          Matches <code>{optout.normalized}</code> · added{" "}
          {new Date(optout.created_at).toLocaleDateString()}
        </span>
      </div>
      <div className="incoming-actions">
        <button
          type="button"
          className="btn btn-danger"
          aria-label={`Remove opt-out ${optout.pattern}`}
          disabled={removing}
          onClick={onRemove}
        >
          {removing ? "Removing…" : "Remove"}
        </button>
      </div>
      {failure ? (
        <p className="field-error" role="alert">
          {failure.status === 404
            ? "This opt-out was already removed. The list will refresh."
            : failure.error}
        </p>
      ) : null}
    </li>
  );
}
