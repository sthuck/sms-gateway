import { NAME_PATH } from "../error-paths";
import { MAX_STREAM_NAME_LEN } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  value: string;
  messages: readonly string[];
  onChange: (name: string) => void;
};

export function StreamNameField({ value, messages, onChange }: Props) {
  const errorId = `error-${NAME_PATH}`;
  const invalid = messages.length > 0;
  return (
    <div className="form-field">
      <label htmlFor="stream-name">Name</label>
      <input
        id="stream-name"
        type="text"
        value={value}
        maxLength={MAX_STREAM_NAME_LEN}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
      />
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
