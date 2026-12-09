import type { Stream } from "../../api/types";
import { isBackfillActive } from "../backfill";
import { BackfillStatusBadge } from "./BackfillStatusBadge";
import { RuleSummary } from "./RuleSummary";

export function StreamSummary({ stream }: { stream: Stream }) {
  return (
    <section aria-label="Stream definition">
      <dl className="summary-grid">
        <dt>Mode</dt>
        <dd>{stream.mode}</dd>
        <dt>Backfill</dt>
        <dd>
          <BackfillStatusBadge status={stream.backfill_status} />
          {isBackfillActive(stream.backfill_status) ? (
            <span className="hint" role="status">
              {" "}
              Re-evaluating existing messages…
            </span>
          ) : null}
        </dd>
        <dt>Version</dt>
        <dd>{stream.version}</dd>
        <dt>Updated</dt>
        <dd>{new Date(stream.updated_at).toLocaleString()}</dd>
      </dl>
      <h2>Conditions</h2>
      <RuleSummary rules={stream.rules_json} />
    </section>
  );
}
