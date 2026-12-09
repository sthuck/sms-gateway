import { useState, type FormEvent } from "react";
import { useFetcher } from "react-router-dom";
import { groupFieldErrors } from "../error-paths";
import type { StreamActionFailure } from "../loaders";
import { inviteActionPath, isInviteSucceeded, type InviteSucceeded } from "../share-actions";
import { FieldErrorText } from "./FieldErrorText";
import { ShareInviteNotes } from "./ShareInviteNotes";
import { ShareInviteSuccess } from "./ShareInviteSuccess";

type Props = {
  streamId: string;
  onDone: () => void;
};

export function ShareInviteForm({ streamId, onDone }: Props) {
  const fetcher = useFetcher<InviteSucceeded | StreamActionFailure>();
  const [email, setEmail] = useState("");
  const submitting = fetcher.state !== "idle";

  if (isInviteSucceeded(fetcher.data)) {
    return (
      <ShareInviteSuccess
        email={fetcher.data.email}
        onDone={onDone}
        onAnother={() => {
          setEmail("");
          fetcher.reset();
        }}
      />
    );
  }

  const failure = fetcher.data;
  const emailErrors = failure ? (groupFieldErrors(failure.errors).get("email") ?? []) : [];
  const invalid = emailErrors.length > 0;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    fetcher.submit(
      { email },
      { method: "post", encType: "application/json", action: inviteActionPath(streamId) },
    );
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      <ShareInviteNotes />
      {failure && !invalid ? (
        <p className="banner banner-error" role="alert">
          {failure.error}
        </p>
      ) : null}
      <div className="form-field">
        <label htmlFor="share-email">Email address</label>
        <input
          id="share-email"
          type="email"
          autoComplete="off"
          autoFocus
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "error-share-email" : undefined}
        />
        <FieldErrorText errorId="error-share-email" messages={emailErrors} />
      </div>
      <div className="dialog-actions">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={submitting || email.trim().length === 0}
        >
          {submitting ? "Sending…" : "Send invite"}
        </button>
      </div>
    </form>
  );
}
