import type { LeafOf, LeafRule, LeafRuleType, RulePath, RuleUpdater } from "../rules";
import { DeviceRuleInput } from "./DeviceRuleInput";
import { KeywordRuleInput } from "./KeywordRuleInput";
import { PatternRuleInput } from "./PatternRuleInput";
import { SimSlotRuleInput } from "./SimSlotRuleInput";
import { ValueRuleInput } from "./ValueRuleInput";

type Props = {
  rule: LeafRule;
  path: RulePath;
  onChange: RuleUpdater<LeafRule>;
};

/** Narrow a leaf updater to one leaf shape; the editor only renders an input matching the rule. */
function narrow<T extends LeafRuleType>(onChange: RuleUpdater<LeafRule>): RuleUpdater<LeafOf<T>> {
  return (update) => onChange((current) => update(current as LeafOf<T>));
}

export function RuleLeafInput({ rule, path, onChange }: Props) {
  switch (rule.type) {
    case "sender_equals":
    case "sender_prefix":
      return (
        <ValueRuleInput
          rule={rule}
          path={path}
          onChange={narrow<"sender_equals" | "sender_prefix">(onChange)}
        />
      );
    case "sender_regex":
    case "body_regex":
      return (
        <PatternRuleInput
          rule={rule}
          path={path}
          onChange={narrow<"sender_regex" | "body_regex">(onChange)}
        />
      );
    case "body_keyword":
      return (
        <KeywordRuleInput rule={rule} path={path} onChange={narrow<"body_keyword">(onChange)} />
      );
    case "device":
      return <DeviceRuleInput rule={rule} path={path} onChange={narrow<"device">(onChange)} />;
    case "sim_slot":
      return <SimSlotRuleInput rule={rule} path={path} onChange={narrow<"sim_slot">(onChange)} />;
  }
}
