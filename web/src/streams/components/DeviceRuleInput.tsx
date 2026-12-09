import { ruleFieldPath } from "../error-paths";
import { useFieldErrors, useRuleEditor } from "../rule-editor-context";
import type { LeafOf, RulePath, RuleUpdater } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: LeafOf<"device">;
  path: RulePath;
  onChange: RuleUpdater<LeafOf<"device">>;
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
          onChange={(event) => {
            const deviceId = event.target.value;
            onChange((current) => ({ ...current, device_id: deviceId }));
          }}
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
          onChange={(event) => {
            const deviceId = event.target.value.trim();
            onChange((current) => ({ ...current, device_id: deviceId }));
          }}
          {...inputProps}
        />
      )}
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
