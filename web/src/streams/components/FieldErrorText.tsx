export function FieldErrorText({
  errorId,
  messages,
}: {
  errorId: string;
  messages: readonly string[];
}) {
  if (messages.length === 0) return null;
  return (
    <p id={errorId} className="field-error">
      {messages.join(" ")}
    </p>
  );
}
