import type { StreamRule } from "../../api/types";
import { describeRule, isGroup } from "../rules";

function RuleSummaryNode({ rule }: { rule: StreamRule }) {
  return (
    <li>
      {describeRule(rule)}
      {isGroup(rule) ? <RuleSummaryList rules={rule.rules} /> : null}
    </li>
  );
}

function RuleSummaryList({ rules }: { rules: StreamRule[] }) {
  return (
    <ul className="rule-summary">
      {rules.map((rule, index) => (
        <RuleSummaryNode key={index} rule={rule} />
      ))}
    </ul>
  );
}

export function RuleSummary({ rules }: { rules: StreamRule[] }) {
  if (rules.length === 0) return <p className="hint">No conditions.</p>;
  return (
    <>
      <p className="hint">All of the following must match:</p>
      <RuleSummaryList rules={rules} />
    </>
  );
}
