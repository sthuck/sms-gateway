import { useState, type FormEvent } from "react";
import { useFetcher } from "react-router-dom";
import { errorsAt, groupFieldErrors } from "../../streams/error-paths";
import { FieldErrorText } from "../../streams/components/FieldErrorText";
import type { StreamActionFailure } from "../../streams/loaders";
import { MAX_AI_OPTOUT_PATTERN_LEN } from "../api";
import { AI_OPTOUTS_ROUTE, isOptoutCreated, type OptoutCreated } from "../loaders";

const PATTERN_ERROR_ID = "error-ai-optout-pattern";
const HINT_ID = "ai-optout-pattern-hint";

/** Add a sender pattern; server field errors (400, 409 duplicate, cap) show next to the input. */
export function AiOptoutForm() {
  const fetcher = useFetcher<OptoutCreated | StreamActionFailure>();
  const [pattern, setPattern] = useState("");
  // The text the current fetcher result belongs to; any edit detaches it.
  const [submitted, setSubmitted] = useState(false);

  const result = submitted ? fetcher.data : undefined;
  const created = isOptoutCreated(result) ? result : null;
  const failure = result && !created ? (result as StreamActionFailure) : null;
  const shown = created ? "" : pattern;

  const fieldErrors = failure ? errorsAt(groupFieldErrors(failure.errors), "pattern") : [];
  const invalid = fieldErrors.length > 0;
  const submitting = fetcher.state !== "idle";
  const trimmed = shown.trim();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmed || submitting) return;
    setSubmitted(true);
    fetcher.submit(
      { pattern: trimmed },
      { method: "post", encType: "application/json", action: AI_OPTOUTS_ROUTE },
    );
  };

  return (
    <form className="optout-form" onSubmit={onSubmit} noValidate>
      <div className="form-field">
        <label htmlFor="ai-optout-pattern">Sender</label>
        <input
          id="ai-optout-pattern"
          type="text"
          autoComplete="off"
          value={shown}
          maxLength={MAX_AI_OPTOUT_PATTERN_LEN}
          onChange={(event) => {
            setPattern(event.target.value);
            setSubmitted(false);
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${HINT_ID} ${PATTERN_ERROR_ID}` : HINT_ID}
        />
        <FieldErrorText errorId={PATTERN_ERROR_ID} messages={fieldErrors} />
        <p id={HINT_ID} className="hint">
          A phone number or sender name, for example <code>+15551234567</code> or{" "}
          <code>MyBank</code>. End with <code>*</code> to match every sender that starts with it,
          for example <code>Bank*</code>.
        </p>
      </div>
      {failure && !invalid ? (
        <p className="banner banner-error" role="alert">
          {failure.error}
        </p>
      ) : null}
      <p className="hint" role="status">
        {created ? `Opted out ${created.pattern}.` : null}
      </p>
      <button type="submit" className="btn btn-primary" disabled={!trimmed || submitting}>
        {submitting ? "Adding…" : "Add opt-out"}
      </button>
    </form>
  );
}
