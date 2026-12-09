import { RULES_ROOT_PATH, ruleNodePath } from "../error-paths";
import { useFieldErrors, useRuleEditor } from "../rule-editor-context";
import {
  changeGroupType,
  GROUP_REQUIRES_CONDITION_MESSAGE,
  removeRuleAt,
  updateRuleAt,
  type DraftRule,
  type GroupRule,
  type RulePath,
} from "../rules";
import { AddRuleControls } from "./AddRuleControls";
import { FieldErrorText } from "./FieldErrorText";
import { RuleNodeEditor } from "./RuleNodeEditor";

function GroupChildren({ rules, path }: { rules: DraftRule[]; path: RulePath }) {
  return (
    <ol className="rule-list">
      {rules.map((rule, index) => (
        <RuleNodeEditor key={rule.key} rule={rule} path={[...path, index]} />
      ))}
    </ol>
  );
}

function GroupHeader({ group, path }: { group: GroupRule; path: RulePath }) {
  const { updateRules } = useRuleEditor();
  return (
    <div className="rule-group-header">
      <select
        aria-label="Group operator"
        value={group.type}
        onChange={(event) =>
          updateRules((rules) =>
            updateRuleAt(rules, path, (current) =>
              changeGroupType(current as GroupRule, event.target.value as "and" | "or"),
            ),
          )
        }
      >
        <option value="and">All of (AND)</option>
        <option value="or">Any of (OR)</option>
      </select>
      <button
        type="button"
        className="btn btn-text"
        onClick={() => updateRules((rules) => removeRuleAt(rules, path))}
      >
        Remove group
      </button>
    </div>
  );
}

/** A nested AND/OR group. */
export function RuleGroupEditor({ group, path }: { group: GroupRule; path: RulePath }) {
  const nodeErrors = useFieldErrors(ruleNodePath(path));
  const childErrors = useFieldErrors(`${ruleNodePath(path)}.rules`);
  return (
    <div className="rule-group" role="group" aria-label={`${group.type.toUpperCase()} group`}>
      <GroupHeader group={group} path={path} />
      <FieldErrorText errorId={nodeErrors.errorId} messages={nodeErrors.messages} />
      <FieldErrorText
        errorId={childErrors.errorId}
        messages={
          childErrors.messages.length === 0 && group.rules.length === 0
            ? [GROUP_REQUIRES_CONDITION_MESSAGE]
            : childErrors.messages
        }
      />
      <GroupChildren rules={group.rules} path={path} />
      <AddRuleControls groupPath={path} />
    </div>
  );
}

/** The top-level `rules_json` array, an implicit AND. */
export function RootRuleGroup({
  rules,
  requiredMessage = null,
}: {
  rules: DraftRule[];
  /** Client-side "add a condition" message, shown after a save attempt or an edit. */
  requiredMessage?: string | null;
}) {
  const { messages, errorId } = useFieldErrors(RULES_ROOT_PATH);
  // A server error at the same spot already says it; do not stack two messages.
  const shown = messages.length > 0 ? messages : requiredMessage ? [requiredMessage] : [];
  return (
    <div
      className="rule-group rule-root"
      role="group"
      aria-label="Conditions"
      aria-describedby={shown.length > 0 ? errorId : undefined}
    >
      <p className="hint">A message belongs to the stream when it matches all of these (AND).</p>
      <FieldErrorText errorId={errorId} messages={shown} role="alert" />
      {rules.length === 0 ? <p className="hint">No conditions yet.</p> : null}
      <GroupChildren rules={rules} path={[]} />
      <AddRuleControls groupPath={[]} />
    </div>
  );
}
