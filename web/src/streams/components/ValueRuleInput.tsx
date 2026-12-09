import { useFieldErrors } from "../rule-editor-context";
import { ruleFieldPath } from "../error-paths";
import { MAX_SENDER_VALUE_LEN, type LeafOf, type RulePath, type RuleUpdater } from "../rules";

type ValueRule = LeafOf<"sender_equals" | "sender_prefix">;
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: ValueRule;
  path: RulePath;
  onChange: RuleUpdater<ValueRule>;
};

export function ValueRuleInput({ rule, path, onChange }: Props) {
  const { messages, errorId, inputProps } = useFieldErrors(ruleFieldPath(path, "value"));
  return (
    <div className="rule-field">
      <input
        type="text"
        aria-label="Sender value"
        placeholder="e.g. +15551234567"
        value={rule.value}
        maxLength={MAX_SENDER_VALUE_LEN}
        onChange={(event) => {
          const value = event.target.value;
          onChange((current) => ({ ...current, value }));
        }}
        {...inputProps}
      />
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
