import { ruleFieldPath } from "../error-paths";
import { useFieldErrors } from "../rule-editor-context";
import { MAX_SIM_SLOT, type LeafOf, type RulePath, type RuleUpdater } from "../rules";
import { FieldErrorText } from "./FieldErrorText";

type Props = {
  rule: LeafOf<"sim_slot">;
  path: RulePath;
  onChange: RuleUpdater<LeafOf<"sim_slot">>;
};

const SLOTS = Array.from({ length: MAX_SIM_SLOT + 1 }, (_, slot) => slot);

export function SimSlotRuleInput({ rule, path, onChange }: Props) {
  const { messages, errorId, inputProps } = useFieldErrors(ruleFieldPath(path, "slot"));
  return (
    <div className="rule-field">
      <select
        aria-label="SIM slot"
        value={rule.slot}
        onChange={(event) => {
          const slot = Number(event.target.value);
          onChange((current) => ({ ...current, slot }));
        }}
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
