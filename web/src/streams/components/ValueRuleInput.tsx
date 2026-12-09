import type { SenderEqualsRule, SenderPrefixRule } from "../../api/types";
import { useFieldErrors } from "../rule-editor-context";
import { ruleFieldPath } from "../error-paths";
import { MAX_SENDER_VALUE_LEN, type RulePath } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: SenderEqualsRule | SenderPrefixRule;
  path: RulePath;
  onChange: (rule: SenderEqualsRule | SenderPrefixRule) => void;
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
        onChange={(event) => onChange({ ...rule, value: event.target.value })}
        {...inputProps}
      />
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
