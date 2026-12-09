import { SHARE_STATUS_LABELS, type ShareDisplayStatus } from "../shares";

export function ShareStatusBadge({ status }: { status: ShareDisplayStatus }) {
  return (
    <span className={`badge badge-share-${status}`} data-status={status}>
      {SHARE_STATUS_LABELS[status]}
    </span>
  );
}
