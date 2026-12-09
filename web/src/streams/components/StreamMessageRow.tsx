import type { StreamMessage } from "../../api/types";

/** Owned pages also carry `matched_by`; shared pages never do, so nothing about rules shows. */
export function StreamMessageRow({
  message,
  showMatch = true,
}: {
  message: StreamMessage;
  /** Hidden in the shared view even if a server sent it. */
  showMatch?: boolean;
}) {
  return (
    <li className="message-row">
      <div className="message-meta">
        <strong>{message.sender}</strong>
        <span>{new Date(message.received_at).toLocaleString()}</span>
        {showMatch && message.matched_by ? (
          <span className="hint">matched by {message.matched_by}</span>
        ) : null}
      </div>
      <p className="plain-body">{message.body}</p>
    </li>
  );
}
