import type { StreamRule } from "../../api/types";
import { countNodes, MAX_RULES_DEPTH, MAX_RULES_NODES } from "../rules";

export function RuleBudgetHint({ rules }: { rules: StreamRule[] }) {
  return (
    <p className="hint">
      {countNodes(rules)} of {MAX_RULES_NODES} rule nodes used; groups nest up to {MAX_RULES_DEPTH}{" "}
      levels.
    </p>
  );
}
