import { useRuleEditor } from "../rule-editor-context";
import { appendRuleAt, canAddRule, createGroup, createLeafRule, type RulePath } from "../rules";

export function AddRuleControls({ groupPath }: { groupPath: RulePath }) {
  const { rules, updateRules } = useRuleEditor();
  const canAddCondition = canAddRule(rules, groupPath, "condition");
  const canAddGroup = canAddRule(rules, groupPath, "group");

  return (
    <div className="rule-add">
      <button
        type="button"
        className="btn"
        disabled={!canAddCondition}
        onClick={() =>
          updateRules((current) =>
            appendRuleAt(current, groupPath, createLeafRule("sender_equals")),
          )
        }
      >
        Add condition
      </button>
      <button
        type="button"
        className="btn"
        disabled={!canAddGroup}
        onClick={() =>
          updateRules((current) => appendRuleAt(current, groupPath, createGroup("or")))
        }
      >
        Add group
      </button>
    </div>
  );
}
