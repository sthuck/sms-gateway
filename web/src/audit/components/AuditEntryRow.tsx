import type { AuditEntry } from "../../api/types";
import { AUDIT_ACTOR_LABELS } from "../filters";
import { AuditClientCell } from "./AuditClientCell";
import { AuditRevokeButton } from "./AuditRevokeButton";
import { AuditTargetCell } from "./AuditTargetCell";

export function AuditEntryRow({ entry }: { entry: AuditEntry }) {
  return (
    <tr>
      <td data-label="When">
        <time dateTime={entry.occurred_at}>{new Date(entry.occurred_at).toLocaleString()}</time>
      </td>
      <td data-label="Action">
        <code>{entry.action}</code>
      </td>
      <td data-label="Done by">{AUDIT_ACTOR_LABELS[entry.actor_type] ?? entry.actor_type}</td>
      <td data-label="Target">
        <AuditTargetCell entry={entry} />
      </td>
      <td data-label="Client">
        <AuditClientCell entry={entry} />
      </td>
      <td data-label="Actions">
        <AuditRevokeButton entry={entry} />
      </td>
    </tr>
  );
}
