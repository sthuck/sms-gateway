export function FieldErrorText({
  errorId,
  messages,
  role,
}: {
  errorId: string;
  messages: readonly string[];
  /** Set `alert` for messages that appear in response to a user action, e.g. a save attempt. */
  role?: "alert";
}) {
  if (messages.length === 0) return null;
  return (
    <p id={errorId} className="field-error" role={role}>
      {messages.join(" ")}
    </p>
  );
}
