import type { AndGroup, OrGroup, StreamRule } from "../api/types";

export const MAX_RULES_DEPTH = 8;
export const MAX_RULES_NODES = 64;
export const MAX_SENDER_VALUE_LEN = 64;
export const MAX_REGEX_PATTERN_LEN = 256;
export const MAX_KEYWORD_LEN = 64;
export const MAX_KEYWORDS = 32;
export const MAX_STREAM_NAME_LEN = 120;
export const MAX_SIM_SLOT = 9;

export type RuleType = StreamRule["type"];
export type GroupRule = AndGroup | OrGroup;
export type LeafRule = Exclude<StreamRule, GroupRule>;
export type LeafRuleType = LeafRule["type"];

/** Index path from the top-level `rules_json` array down to a node. `[]` is the root list. */
export type RulePath = readonly number[];

export const LEAF_RULE_TYPES: readonly LeafRuleType[] = [
  "sender_equals",
  "sender_prefix",
  "sender_regex",
  "body_keyword",
  "body_regex",
  "device",
  "sim_slot",
];

export const RULE_TYPE_LABELS: Record<RuleType, string> = {
  sender_equals: "Sender equals",
  sender_prefix: "Sender starts with",
  sender_regex: "Sender matches regex",
  body_keyword: "Body contains keywords",
  body_regex: "Body matches regex",
  device: "Received on device",
  sim_slot: "Received on SIM slot",
  and: "All of (AND)",
  or: "Any of (OR)",
};

export function isGroup(rule: StreamRule): rule is GroupRule {
  return rule.type === "and" || rule.type === "or";
}

export function createLeafRule(type: LeafRuleType): LeafRule {
  switch (type) {
    case "sender_equals":
    case "sender_prefix":
      return { type, value: "" };
    case "sender_regex":
    case "body_regex":
      return { type, pattern: "" };
    case "body_keyword":
      return { type, match: "any", keywords: [""] };
    case "device":
      return { type, device_id: "" };
    case "sim_slot":
      return { type, slot: 0 };
  }
}

/** New groups start with one blank condition because the API rejects empty groups. */
export function createGroup(type: "and" | "or"): GroupRule {
  return { type, rules: [createLeafRule("sender_equals")] };
}

/** Switch a leaf to another leaf type, keeping the typed text when the shapes are compatible. */
export function changeLeafType(rule: LeafRule, type: LeafRuleType): LeafRule {
  const next = createLeafRule(type);
  if ("value" in rule && "value" in next) return { ...next, value: rule.value };
  if ("pattern" in rule && "pattern" in next) return { ...next, pattern: rule.pattern };
  return next;
}

export function changeGroupType(group: GroupRule, type: "and" | "or"): GroupRule {
  return { type, rules: group.rules };
}

function updateList(
  list: StreamRule[],
  parentPath: RulePath,
  fn: (siblings: StreamRule[]) => StreamRule[],
): StreamRule[] {
  const [head, ...rest] = parentPath;
  if (head === undefined) return fn(list);
  return list.map((rule, index) =>
    index === head && isGroup(rule) ? { ...rule, rules: updateList(rule.rules, rest, fn) } : rule,
  );
}

export function getRuleAt(rules: StreamRule[], path: RulePath): StreamRule | undefined {
  let list = rules;
  let found: StreamRule | undefined;
  for (const index of path) {
    found = list[index];
    if (!found) return undefined;
    list = isGroup(found) ? found.rules : [];
  }
  return found;
}

export function updateRuleAt(
  rules: StreamRule[],
  path: RulePath,
  updater: (rule: StreamRule) => StreamRule,
): StreamRule[] {
  const index = path[path.length - 1];
  if (index === undefined) return rules;
  return updateList(rules, path.slice(0, -1), (siblings) =>
    siblings.map((rule, i) => (i === index ? updater(rule) : rule)),
  );
}

export function removeRuleAt(rules: StreamRule[], path: RulePath): StreamRule[] {
  const index = path[path.length - 1];
  if (index === undefined) return rules;
  return updateList(rules, path.slice(0, -1), (siblings) => siblings.filter((_, i) => i !== index));
}

/** Append to the group at `groupPath` (`[]` appends to the top-level implicit AND). */
export function appendRuleAt(
  rules: StreamRule[],
  groupPath: RulePath,
  rule: StreamRule,
): StreamRule[] {
  return updateList(rules, groupPath, (siblings) => [...siblings, rule]);
}

export function countNodes(rules: readonly StreamRule[]): number {
  return rules.reduce((total, rule) => total + 1 + (isGroup(rule) ? countNodes(rule.rules) : 0), 0);
}

/** Depth of the deepest node; top-level nodes are depth 1. */
export function maxDepth(rules: readonly StreamRule[]): number {
  return rules.reduce((deepest, rule) => {
    const depth = 1 + (isGroup(rule) ? maxDepth(rule.rules) : 0);
    return Math.max(deepest, depth);
  }, 0);
}

export type AddKind = "condition" | "group";

/** Whether a new condition (1 node) or group (group + starter condition) fits the API limits. */
export function canAddRule(rules: StreamRule[], groupPath: RulePath, kind: AddKind): boolean {
  const addedNodes = kind === "group" ? 2 : 1;
  const addedDepth = kind === "group" ? 2 : 1;
  return (
    countNodes(rules) + addedNodes <= MAX_RULES_NODES &&
    groupPath.length + addedDepth <= MAX_RULES_DEPTH
  );
}

function isCompleteLeaf(rule: LeafRule): boolean {
  switch (rule.type) {
    case "sender_equals":
    case "sender_prefix":
      return rule.value.length > 0 && rule.value.length <= MAX_SENDER_VALUE_LEN;
    case "sender_regex":
    case "body_regex":
      return rule.pattern.length > 0 && rule.pattern.length <= MAX_REGEX_PATTERN_LEN;
    case "body_keyword":
      return (
        rule.keywords.length > 0 &&
        rule.keywords.length <= MAX_KEYWORDS &&
        rule.keywords.every((kw) => kw.length > 0 && kw.length <= MAX_KEYWORD_LEN)
      );
    case "device":
      return rule.device_id.length > 0;
    case "sim_slot":
      return Number.isInteger(rule.slot) && rule.slot >= 0 && rule.slot <= MAX_SIM_SLOT;
  }
}

/** True when every node has the fields the API requires (regex validity is left to the server). */
export function isRuleComplete(rule: StreamRule): boolean {
  if (isGroup(rule)) return rule.rules.length > 0 && rule.rules.every(isRuleComplete);
  return isCompleteLeaf(rule);
}

export function hasIncompleteRules(rules: readonly StreamRule[]): boolean {
  return !rules.every(isRuleComplete);
}

export function serializeRule(rule: StreamRule): StreamRule {
  switch (rule.type) {
    case "and":
    case "or":
      return { type: rule.type, rules: rule.rules.map(serializeRule) };
    case "sender_equals":
    case "sender_prefix":
      return { type: rule.type, value: rule.value };
    case "sender_regex":
    case "body_regex":
      return { type: rule.type, pattern: rule.pattern };
    case "body_keyword":
      return { type: rule.type, match: rule.match, keywords: [...rule.keywords] };
    case "device":
      return { type: rule.type, device_id: rule.device_id };
    case "sim_slot":
      return { type: rule.type, slot: rule.slot };
  }
}

/** Canonical API payload for `rules_json`: known keys only, in a stable order. */
export function serializeRules(rules: readonly StreamRule[]): StreamRule[] {
  return rules.map(serializeRule);
}

export function rulesEqual(a: readonly StreamRule[], b: readonly StreamRule[]): boolean {
  return JSON.stringify(serializeRules(a)) === JSON.stringify(serializeRules(b));
}

export function describeRule(rule: StreamRule): string {
  switch (rule.type) {
    case "sender_equals":
      return `Sender equals "${rule.value}"`;
    case "sender_prefix":
      return `Sender starts with "${rule.value}"`;
    case "sender_regex":
      return `Sender matches /${rule.pattern}/`;
    case "body_regex":
      return `Body matches /${rule.pattern}/`;
    case "body_keyword":
      return `Body contains ${rule.match === "all" ? "all" : "any"} of: ${rule.keywords.join(", ")}`;
    case "device":
      return `Received on device ${rule.device_id}`;
    case "sim_slot":
      return `Received on SIM slot ${rule.slot}`;
    case "and":
      return "All of";
    case "or":
      return "Any of";
  }
}
