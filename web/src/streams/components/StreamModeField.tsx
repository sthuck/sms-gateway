import type { StreamMode } from "../../api/types";

type Props = {
  mode: StreamMode;
  aiEnabled: boolean;
  onChange: (mode: StreamMode) => void;
};

/** Placeholder for AI / hybrid streams; hidden unless the build-time flag is on. */
export function StreamModeField({ mode, aiEnabled, onChange }: Props) {
  if (!aiEnabled) return null;
  return (
    <div className="form-field">
      <label htmlFor="stream-mode">Mode</label>
      <select
        id="stream-mode"
        value={mode}
        onChange={(event) => onChange(event.target.value as StreamMode)}
      >
        <option value="rules">Rules</option>
        <option value="hybrid">Hybrid (rules + AI)</option>
        <option value="ai">AI</option>
      </select>
      <p className="hint">
        AI classification is not available yet. Previews only evaluate the rules part.
      </p>
    </div>
  );
}
