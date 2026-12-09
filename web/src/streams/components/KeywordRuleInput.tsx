import type { BodyKeywordRule } from "../../api/types";
import { ruleFieldPath } from "../error-paths";
import { useFieldErrors } from "../rule-editor-context";
import { MAX_KEYWORD_LEN, MAX_KEYWORDS, type RulePath } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: BodyKeywordRule;
  path: RulePath;
  onChange: (rule: BodyKeywordRule) => void;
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

  const setKeyword = (index: number, value: string) =>
    onChange({ ...rule, keywords: rule.keywords.map((kw, i) => (i === index ? value : kw)) });

  return (
    <div className="rule-field">
      <select
        aria-label="Keyword match mode"
        value={rule.match}
        onChange={(event) => onChange({ ...rule, match: event.target.value as "any" | "all" })}
        {...matchErrors.inputProps}
      >
        <option value="any">Any keyword</option>
        <option value="all">All keywords</option>
      </select>
      <FieldErrorText errorId={matchErrors.errorId} messages={matchErrors.messages} />
      <ul className="keyword-list">
        {rule.keywords.map((keyword, index) => (
          <KeywordInput
            key={index}
            path={path}
            index={index}
            value={keyword}
            onChange={(value) => setKeyword(index, value)}
            onRemove={() =>
              onChange({ ...rule, keywords: rule.keywords.filter((_, i) => i !== index) })
            }
          />
        ))}
      </ul>
      <FieldErrorText errorId={listErrors.errorId} messages={listErrors.messages} />
      <button
        type="button"
        className="btn"
        disabled={rule.keywords.length >= MAX_KEYWORDS}
        onClick={() => onChange({ ...rule, keywords: [...rule.keywords, ""] })}
      >
        Add keyword
      </button>
    </div>
  );
}
