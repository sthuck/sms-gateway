import type { LeafRule, RulePath } from "../rules";
import { DeviceRuleInput } from "./DeviceRuleInput";
import { KeywordRuleInput } from "./KeywordRuleInput";
import { PatternRuleInput } from "./PatternRuleInput";
import { SimSlotRuleInput } from "./SimSlotRuleInput";
import { ValueRuleInput } from "./ValueRuleInput";

type Props = {
  rule: LeafRule;
  path: RulePath;
  onChange: (rule: LeafRule) => void;
};

export function RuleLeafInput({ rule, path, onChange }: Props) {
  switch (rule.type) {
    case "sender_equals":
    case "sender_prefix":
      return <ValueRuleInput rule={rule} path={path} onChange={onChange} />;
    case "sender_regex":
    case "body_regex":
      return <PatternRuleInput rule={rule} path={path} onChange={onChange} />;
    case "body_keyword":
      return <KeywordRuleInput rule={rule} path={path} onChange={onChange} />;
    case "device":
      return <DeviceRuleInput rule={rule} path={path} onChange={onChange} />;
    case "sim_slot":
      return <SimSlotRuleInput rule={rule} path={path} onChange={onChange} />;
  }
}
