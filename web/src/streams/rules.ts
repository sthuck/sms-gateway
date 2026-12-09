import type { AndGroup, BodyKeywordRule, OrGroup, StreamMode, StreamRule } from "../api/types";

export const MAX_RULES_DEPTH = 8;
export const MAX_RULES_NODES = 64;
export const MAX_SENDER_VALUE_LEN = 64;
export const MAX_REGEX_PATTERN_LEN = 256;
export const MAX_KEYWORD_LEN = 64;
export const MAX_KEYWORDS = 32;
export const MAX_STREAM_NAME_LEN = 120;
export const MAX_SIM_SLOT = 9;

export type RuleType = StreamRule["type"];

/**
 * Editor-side rule nodes. Each carries a stable `key` (React key / focus identity) that never
 * reaches the API: `serializeRules` emits only the contract fields.
 */
type Keyed = { key: string };
type PlainLeaf = Exclude<StreamRule, { type: "and" | "or" | "body_keyword" }>;
export type DraftKeywordRule = BodyKeywordRule & Keyed & { keywordKeys: string[] };
export type LeafRule = (PlainLeaf & Keyed) | DraftKeywordRule;
export type GroupRule = Keyed & { type: "and" | "or"; rules: DraftRule[] };
export type DraftRule = LeafRule | GroupRule;
export type LeafRuleType = LeafRule["type"];
export type LeafOf<T extends LeafRuleType> = Extract<LeafRule, { type: T }>;

/** Edit a node through an updater so it applies to the latest node, not the rendered one. */
export type RuleUpdater<R> = (update: (rule: R) => R) => void;

let keyCounter = 0;
export function nextKey(): string {
  keyCounter += 1;
  return `r${keyCounter}`;
}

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

export function isGroup<R extends { type: string }>(
  rule: R,
): rule is Extract<R, { type: "and" | "or" }> {
  return rule.type === "and" || rule.type === "or";
}

/** Wrap API rules into editor nodes with fresh stable keys. */
export function toDraftRules(rules: readonly StreamRule[]): DraftRule[] {
  return rules.map(toDraftRule);
}

function toDraftRule(rule: StreamRule): DraftRule {
  switch (rule.type) {
    case "and":
    case "or":
      return { key: nextKey(), type: rule.type, rules: toDraftRules(rule.rules) };
    case "body_keyword":
      return {
        key: nextKey(),
        type: rule.type,
        match: rule.match,
        keywords: [...rule.keywords],
        keywordKeys: rule.keywords.map(nextKey),
      };
    default:
      return { ...rule, key: nextKey() };
  }
}

export function createLeafRule(type: LeafRuleType, key = nextKey()): LeafRule {
  switch (type) {
    case "sender_equals":
    case "sender_prefix":
      return { key, type, value: "" };
    case "sender_regex":
    case "body_regex":
      return { key, type, pattern: "" };
    case "body_keyword":
      return { key, type, match: "any", keywords: [""], keywordKeys: [nextKey()] };
    case "device":
      return { key, type, device_id: "" };
    case "sim_slot":
      return { key, type, slot: 0 };
  }
}

/** New groups start with one blank condition because the API rejects empty groups. */
export function createGroup(type: "and" | "or"): GroupRule {
  return { key: nextKey(), type, rules: [createLeafRule("sender_equals")] };
}

/** Switch a leaf to another leaf type, keeping the typed text when the shapes are compatible. */
export function changeLeafType(rule: LeafRule, type: LeafRuleType): LeafRule {
  const next = createLeafRule(type, rule.key);
  if ("value" in rule && "value" in next) return { ...next, value: rule.value };
  if ("pattern" in rule && "pattern" in next) return { ...next, pattern: rule.pattern };
  return next;
}

export function changeGroupType(group: GroupRule, type: "and" | "or"): GroupRule {
  return { key: group.key, type, rules: group.rules };
}

function updateList(
  list: DraftRule[],
  parentPath: RulePath,
  fn: (siblings: DraftRule[]) => DraftRule[],
): DraftRule[] {
  const [head, ...rest] = parentPath;
  if (head === undefined) return fn(list);
  return list.map((rule, index) =>
    index === head && isGroup(rule) ? { ...rule, rules: updateList(rule.rules, rest, fn) } : rule,
  );
}

export function getRuleAt(rules: DraftRule[], path: RulePath): DraftRule | undefined {
  let list = rules;
  let found: DraftRule | undefined;
  for (const index of path) {
    found = list[index];
    if (!found) return undefined;
    list = isGroup(found) ? found.rules : [];
  }
  return found;
}

export function updateRuleAt(
  rules: DraftRule[],
  path: RulePath,
  updater: (rule: DraftRule) => DraftRule,
): DraftRule[] {
  const index = path[path.length - 1];
  if (index === undefined) return rules;
  return updateList(rules, path.slice(0, -1), (siblings) =>
    siblings.map((rule, i) => (i === index ? updater(rule) : rule)),
  );
}

export function removeRuleAt(rules: DraftRule[], path: RulePath): DraftRule[] {
  const index = path[path.length - 1];
  if (index === undefined) return rules;
  return updateList(rules, path.slice(0, -1), (siblings) => siblings.filter((_, i) => i !== index));
}

/** Append to the group at `groupPath` (`[]` appends to the top-level implicit AND). */
export function appendRuleAt(
  rules: DraftRule[],
  groupPath: RulePath,
  rule: DraftRule,
): DraftRule[] {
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
export function canAddRule(rules: DraftRule[], groupPath: RulePath, kind: AddKind): boolean {
  const addedNodes = kind === "group" ? 2 : 1;
  const addedDepth = kind === "group" ? 2 : 1;
  return (
    countNodes(rules) + addedNodes <= MAX_RULES_NODES &&
    groupPath.length + addedDepth <= MAX_RULES_DEPTH
  );
}

function isCompleteLeaf(rule: Exclude<StreamRule, AndGroup | OrGroup>): boolean {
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

export const CONDITIONS_REQUIRED_MESSAGE = "Add at least one condition.";
export const GROUP_REQUIRES_CONDITION_MESSAGE = "Add at least one condition to this group.";

/** Rules and hybrid streams need at least one condition; AI streams may have none. */
export function modeRequiresConditions(mode: StreamMode): boolean {
  return mode !== "ai";
}

/** Why the draft cannot be saved for lack of conditions, or `null` when it can. */
export function conditionsRequiredMessage(
  mode: StreamMode,
  rules: readonly StreamRule[],
): string | null {
  return modeRequiresConditions(mode) && rules.length === 0 ? CONDITIONS_REQUIRED_MESSAGE : null;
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

export function addKeyword(rule: DraftKeywordRule): DraftKeywordRule {
  return {
    ...rule,
    keywords: [...rule.keywords, ""],
    keywordKeys: [...rule.keywordKeys, nextKey()],
  };
}

export function removeKeywordAt(rule: DraftKeywordRule, index: number): DraftKeywordRule {
  return {
    ...rule,
    keywords: rule.keywords.filter((_, i) => i !== index),
    keywordKeys: rule.keywordKeys.filter((_, i) => i !== index),
  };
}

export function setKeywordAt(
  rule: DraftKeywordRule,
  index: number,
  text: string,
): DraftKeywordRule {
  return { ...rule, keywords: rule.keywords.map((kw, i) => (i === index ? text : kw)) };
}
