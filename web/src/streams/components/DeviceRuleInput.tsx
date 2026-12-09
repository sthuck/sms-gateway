import type { DeviceRule } from "../../api/types";
import { ruleFieldPath } from "../error-paths";
import { useFieldErrors, useRuleEditor } from "../rule-editor-context";
import type { RulePath } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: DeviceRule;
  path: RulePath;
  onChange: (rule: DeviceRule) => void;
};

export function DeviceRuleInput({ rule, path, onChange }: Props) {
  const { devices } = useRuleEditor();
  const { messages, errorId, inputProps } = useFieldErrors(ruleFieldPath(path, "device_id"));
  const known = devices.some((device) => device.id === rule.device_id);

  return (
    <div className="rule-field">
      {devices.length > 0 ? (
        <select
          aria-label="Device"
          value={rule.device_id}
          onChange={(event) => onChange({ ...rule, device_id: event.target.value })}
          {...inputProps}
        >
          <option value="">Choose a device…</option>
          {rule.device_id && !known ? (
            <option value={rule.device_id}>{rule.device_id}</option>
          ) : null}
          {devices.map((device) => (
            <option key={device.id} value={device.id}>
              {device.status === "revoked" ? `${device.name} (revoked)` : device.name}
            </option>
          ))}
        </select>
      ) : (
        <input
          type="text"
          className="mono"
          aria-label="Device ID"
          placeholder="Device UUID"
          value={rule.device_id}
          onChange={(event) => onChange({ ...rule, device_id: event.target.value.trim() })}
          {...inputProps}
        />
      )}
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
