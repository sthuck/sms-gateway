import type { StreamBackfillStatus } from "../../api/types";
import { BACKFILL_LABELS } from "../backfill";

export function BackfillStatusBadge({ status }: { status: StreamBackfillStatus }) {
  return (
    <span className={`badge badge-${status}`} data-status={status}>
      {BACKFILL_LABELS[status]}
    </span>
  );
}
