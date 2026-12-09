import type { AuditEntry } from "../../api/types";

/**
 * IP and user agent are only returned for the owner's own actions. For people you shared with
 * they are `null` by design, which is "hidden", not an error.
 */
export function AuditClientCell({ entry }: { entry: AuditEntry }) {
  if (!entry.ip && !entry.user_agent) {
    return entry.actor_type === "grantee" ? (
      <span className="hint" title="Not shown for actions by people you shared with">
        hidden
      </span>
    ) : (
      <span className="hint">—</span>
    );
  }
  return (
    <>
      {entry.ip ? <span className="mono">{entry.ip}</span> : <span className="hint">—</span>}
      {entry.user_agent ? (
        <span className="audit-ua hint" title={entry.user_agent}>
          {entry.user_agent}
        </span>
      ) : null}
    </>
  );
}
