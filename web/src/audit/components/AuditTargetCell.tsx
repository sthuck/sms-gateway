import { Link } from "react-router-dom";
import type { AuditEntry } from "../../api/types";
import { shortId } from "../revoke";

/** What the row acted on, linked to the page where it lives; every part may be missing. */
export function AuditTargetCell({ entry }: { entry: AuditEntry }) {
  const { target_type: type, target_id: id, stream_id: streamId } = entry;
  const parts: React.ReactNode[] = [];

  if (type === "owner_access_token" && id) {
    parts.push(
      <Link key="token" to="/tokens">
        Access token <span className="mono">{shortId(id)}</span>
      </Link>,
    );
  } else if (type === "stream_share" && id) {
    parts.push(<span key="share">Share {shortId(id)}</span>);
  } else if (type === "device" && id) {
    parts.push(
      <Link key="device" to="/devices">
        Device <span className="mono">{shortId(id)}</span>
      </Link>,
    );
  } else if (type || id) {
    parts.push(<span key="other">{[type, id && shortId(id)].filter(Boolean).join(" ")}</span>);
  }
  if (streamId) {
    parts.push(
      <Link key="stream" to={`/streams/${streamId}`}>
        Stream <span className="mono">{shortId(streamId)}</span>
      </Link>,
    );
  }
  if (typeof entry.message_count === "number") {
    parts.push(
      <span key="count" className="hint">
        {entry.message_count} {entry.message_count === 1 ? "message" : "messages"}
      </span>,
    );
  }

  if (parts.length === 0) return <span className="hint">—</span>;
  return (
    <>
      {parts.map((part, index) => (
        <span key={index} className="audit-target-part">
          {part}
        </span>
      ))}
    </>
  );
}
