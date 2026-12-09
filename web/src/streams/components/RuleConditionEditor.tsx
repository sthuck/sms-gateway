import { ruleNodePath } from "../error-paths";
import { useFieldErrors, useRuleEditor } from "../rule-editor-context";
import {
  changeLeafType,
  LEAF_RULE_TYPES,
  RULE_TYPE_LABELS,
  removeRuleAt,
  updateRuleAt,
  type LeafRule,
  type LeafRuleType,
  type RulePath,
} from "../rules";
import { FieldErrorText } from "./FieldErrorText";
import { RuleLeafInput } from "./RuleLeafInput";

export function RuleConditionEditor({ rule, path }: { rule: LeafRule; path: RulePath }) {
  const { updateRules } = useRuleEditor();
  const nodeErrors = useFieldErrors(ruleNodePath(path));
  const typeErrors = useFieldErrors(`${ruleNodePath(path)}.type`);

  return (
    <div className="rule-condition">
      <div className="rule-row">
        <select
          aria-label="Condition type"
          value={rule.type}
          onChange={(event) =>
            updateRules((rules) =>
              updateRuleAt(rules, path, (current) =>
                changeLeafType(current as LeafRule, event.target.value as LeafRuleType),
              ),
            )
          }
          {...typeErrors.inputProps}
        >
          {LEAF_RULE_TYPES.map((type) => (
            <option key={type} value={type}>
              {RULE_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
        <RuleLeafInput
          rule={rule}
          path={path}
          onChange={(update) =>
            updateRules((rules) =>
              updateRuleAt(rules, path, (current) => update(current as LeafRule)),
            )
          }
        />
        <button
          type="button"
          className="btn btn-text"
          onClick={() => updateRules((rules) => removeRuleAt(rules, path))}
        >
          Remove condition
        </button>
      </div>
      <FieldErrorText errorId={typeErrors.errorId} messages={typeErrors.messages} />
      <FieldErrorText errorId={nodeErrors.errorId} messages={nodeErrors.messages} />
    </div>
  );
}
