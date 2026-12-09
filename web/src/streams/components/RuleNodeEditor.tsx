import type { StreamRule } from "../../api/types";
import { isGroup, type RulePath } from "../rules";
import { RuleConditionEditor } from "./RuleConditionEditor";
import { RuleGroupEditor } from "./RuleGroupEditor";

export function RuleNodeEditor({ rule, path }: { rule: StreamRule; path: RulePath }) {
  return (
    <li className="rule-node">
      {isGroup(rule) ? (
        <RuleGroupEditor group={rule} path={path} />
      ) : (
        <RuleConditionEditor rule={rule} path={path} />
      )}
    </li>
  );
}
