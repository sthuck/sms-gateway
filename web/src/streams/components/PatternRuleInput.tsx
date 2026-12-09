import type { BodyRegexRule, SenderRegexRule } from "../../api/types";
import { ruleFieldPath } from "../error-paths";
import { useFieldErrors } from "../rule-editor-context";
import { MAX_REGEX_PATTERN_LEN, type RulePath } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: SenderRegexRule | BodyRegexRule;
  path: RulePath;
  onChange: (rule: SenderRegexRule | BodyRegexRule) => void;
};

export function PatternRuleInput({ rule, path, onChange }: Props) {
  const { messages, errorId, inputProps } = useFieldErrors(ruleFieldPath(path, "pattern"));
  return (
    <div className="rule-field">
      <input
        type="text"
        className="mono"
        aria-label="Regex pattern"
        placeholder="e.g. ^Your code is \d{6}$"
        value={rule.pattern}
        maxLength={MAX_REGEX_PATTERN_LEN}
        spellCheck={false}
        onChange={(event) => onChange({ ...rule, pattern: event.target.value })}
        {...inputProps}
      />
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
