import type { ShareStatus } from "../../api/types";
import { SHARE_STATUS_LABELS } from "../shares";

export function ShareStatusBadge({ status }: { status: ShareStatus }) {
  return (
    <span className={`badge badge-share-${status}`} data-status={status}>
      {SHARE_STATUS_LABELS[status]}
    </span>
  );
}
