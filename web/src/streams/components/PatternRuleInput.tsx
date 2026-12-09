import { ruleFieldPath } from "../error-paths";
import { useFieldErrors } from "../rule-editor-context";
import { MAX_REGEX_PATTERN_LEN, type LeafOf, type RulePath, type RuleUpdater } from "../rules";

type PatternRule = LeafOf<"sender_regex" | "body_regex">;
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: PatternRule;
  path: RulePath;
  onChange: RuleUpdater<PatternRule>;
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
        onChange={(event) => {
          const pattern = event.target.value;
          onChange((current) => ({ ...current, pattern }));
        }}
        {...inputProps}
      />
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
