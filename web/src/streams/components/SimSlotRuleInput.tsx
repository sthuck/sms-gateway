import type { SimSlotRule } from "../../api/types";
import { ruleFieldPath } from "../error-paths";
import { useFieldErrors } from "../rule-editor-context";
import { MAX_SIM_SLOT, type RulePath } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: SimSlotRule;
  path: RulePath;
  onChange: (rule: SimSlotRule) => void;
};

const SLOTS = Array.from({ length: MAX_SIM_SLOT + 1 }, (_, slot) => slot);

export function SimSlotRuleInput({ rule, path, onChange }: Props) {
  const { messages, errorId, inputProps } = useFieldErrors(ruleFieldPath(path, "slot"));
  return (
    <div className="rule-field">
      <select
        aria-label="SIM slot"
        value={rule.slot}
        onChange={(event) => onChange({ ...rule, slot: Number(event.target.value) })}
        {...inputProps}
      >
        {SLOTS.map((slot) => (
          <option key={slot} value={slot}>
            Slot {slot}
          </option>
        ))}
      </select>
      <FieldErrorText errorId={errorId} messages={messages} />
    </div>
  );
}
