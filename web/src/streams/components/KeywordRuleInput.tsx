import { ruleFieldPath } from "../error-paths";
import { useFieldErrors } from "../rule-editor-context";
import {
  addKeyword,
  MAX_KEYWORD_LEN,
  MAX_KEYWORDS,
  removeKeywordAt,
  setKeywordAt,
  type DraftKeywordRule,
  type RuleUpdater,
  type RulePath,
} from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: DraftKeywordRule;
  path: RulePath;
  onChange: RuleUpdater<DraftKeywordRule>;
};

function KeywordInput({
  path,
  index,
  value,
  onChange,
  onRemove,
}: {
  path: RulePath;
  index: number;
  value: string;
  onChange: (value: string) => void;
  onRemove: () => void;
}) {
  const { messages, errorId, inputProps } = useFieldErrors(
    ruleFieldPath(path, `keywords[${index}]`),
  );
  return (
    <li className="keyword-item">
      <input
        type="text"
        aria-label={`Keyword ${index + 1}`}
        value={value}
        maxLength={MAX_KEYWORD_LEN}
        onChange={(event) => onChange(event.target.value)}
        {...inputProps}
      />
      <button type="button" className="btn btn-text" onClick={onRemove}>
        Remove keyword
      </button>
      <FieldErrorText errorId={errorId} messages={messages} />
    </li>
  );
}

export function KeywordRuleInput({ rule, path, onChange }: Props) {
  const listErrors = useFieldErrors(ruleFieldPath(path, "keywords"));
  const matchErrors = useFieldErrors(ruleFieldPath(path, "match"));

  return (
    <div className="rule-field">
      <select
        aria-label="Keyword match mode"
        value={rule.match}
        onChange={(event) => {
          const match = event.target.value as "any" | "all";
          onChange((current) => ({ ...current, match }));
        }}
        {...matchErrors.inputProps}
      >
        <option value="any">Any keyword</option>
        <option value="all">All keywords</option>
      </select>
      <FieldErrorText errorId={matchErrors.errorId} messages={matchErrors.messages} />
      <ul className="keyword-list">
        {rule.keywords.map((keyword, index) => (
          <KeywordInput
            key={rule.keywordKeys[index] ?? index}
            path={path}
            index={index}
            value={keyword}
            onChange={(value) => onChange((current) => setKeywordAt(current, index, value))}
            onRemove={() => onChange((current) => removeKeywordAt(current, index))}
          />
        ))}
      </ul>
      <FieldErrorText errorId={listErrors.errorId} messages={listErrors.messages} />
      <button
        type="button"
        className="btn"
        disabled={rule.keywords.length >= MAX_KEYWORDS}
        onClick={() => onChange(addKeyword)}
      >
        Add keyword
      </button>
    </div>
  );
}
