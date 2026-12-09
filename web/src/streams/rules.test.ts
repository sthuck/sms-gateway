import { describe, expect, it } from "vitest";
import type { StreamRule } from "../api/types";
import {
  appendRuleAt,
  canAddRule,
  changeGroupType,
  CONDITIONS_REQUIRED_MESSAGE,
  changeLeafType,
  conditionsRequiredMessage,
  countNodes,
  createGroup,
  createLeafRule,
  getRuleAt,
  hasIncompleteRules,
  maxDepth,
  removeRuleAt,
  rulesEqual,
  serializeRules,
  setKeywordAt,
  addKeyword,
  removeKeywordAt,
  toDraftRules,
  updateRuleAt,
  type DraftKeywordRule,
  type LeafRule,
  type DraftRule,
  MAX_RULES_DEPTH,
  MAX_RULES_NODES,
} from "./rules";

const nestedApi: StreamRule[] = [
  { type: "sender_equals", value: "BANK" },
  {
    type: "or",
    rules: [
      { type: "body_regex", pattern: "otp" },
      { type: "and", rules: [{ type: "sim_slot", slot: 1 }] },
    ],
  },
];
const nested = toDraftRules(nestedApi);

function chain(depth: number): DraftRule[] {
  let rule: StreamRule = { type: "sim_slot", slot: 0 };
  for (let level = 1; level < depth; level += 1) rule = { type: "and", rules: [rule] };
  return toDraftRules([rule]);
}

const api = (rule: DraftRule | undefined) => (rule ? serializeRules([rule])[0] : undefined);

describe("immutable updates by path", () => {
  it("reads nested nodes", () => {
    expect(api(getRuleAt(nested, [1, 1, 0]))).toEqual({ type: "sim_slot", slot: 1 });
    expect(getRuleAt(nested, [5])).toBeUndefined();
    expect(getRuleAt(nested, [0, 0])).toBeUndefined();
  });

  it("updates a nested node without mutating the original tree", () => {
    const snapshot = structuredClone(nested);
    const next = updateRuleAt(
      nested,
      [1, 0],
      (rule) =>
        ({
          ...rule,
          type: "body_regex",
          pattern: "code",
        }) as DraftRule,
    );
    expect(api(getRuleAt(next, [1, 0]))).toEqual({ type: "body_regex", pattern: "code" });
    expect(getRuleAt(next, [1, 0])?.key).toBe(getRuleAt(nested, [1, 0])?.key);
    expect(nested).toEqual(snapshot);
    expect(next[0]).toBe(nested[0]);
  });

  it("removes a node by path", () => {
    expect(serializeRules(removeRuleAt(nested, [1, 0]))).toEqual([
      { type: "sender_equals", value: "BANK" },
      { type: "or", rules: [{ type: "and", rules: [{ type: "sim_slot", slot: 1 }] }] },
    ]);
    expect(removeRuleAt(nested, [0])).toHaveLength(1);
  });

  it("appends to the root list and to nested groups", () => {
    const added = createLeafRule("device");
    expect(appendRuleAt(nested, [], added)).toHaveLength(3);
    const inner = appendRuleAt(nested, [1, 1], added);
    expect(getRuleAt(inner, [1, 1, 1])).toBe(added);
    expect(nested).toHaveLength(2);
  });

  it("ignores empty or invalid paths", () => {
    expect(updateRuleAt(nested, [], (r) => r)).toBe(nested);
    expect(removeRuleAt(nested, [])).toBe(nested);
  });
});

describe("type switching", () => {
  it("keeps compatible text when switching leaf types", () => {
    const equals = { ...createLeafRule("sender_equals"), value: "ACME" } as LeafRule;
    const prefix = changeLeafType(equals, "sender_prefix");
    expect(api(prefix)).toEqual({ type: "sender_prefix", value: "ACME" });
    expect(prefix.key).toBe(equals.key);
    const regex = { ...createLeafRule("sender_regex"), pattern: "^a" } as LeafRule;
    expect(api(changeLeafType(regex, "body_regex"))).toEqual({ type: "body_regex", pattern: "^a" });
    expect(api(changeLeafType(equals, "sim_slot"))).toEqual({ type: "sim_slot", slot: 0 });
  });

  it("switches a group between and/or keeping children", () => {
    const group = createGroup("and");
    const switched = changeGroupType(group, "or");
    expect(switched).toEqual({ key: group.key, type: "or", rules: group.rules });
  });
});

describe("limits", () => {
  it("counts nodes and depth", () => {
    expect(countNodes(nested)).toBe(5);
    expect(maxDepth(nested)).toBe(3);
    expect(maxDepth([])).toBe(0);
  });

  it("blocks adds that would exceed the depth limit", () => {
    const deep = chain(MAX_RULES_DEPTH);
    const deepestGroupPath = Array.from({ length: MAX_RULES_DEPTH - 1 }, () => 0);
    expect(maxDepth(deep)).toBe(MAX_RULES_DEPTH);
    expect(canAddRule(deep, deepestGroupPath, "condition")).toBe(true);
    expect(canAddRule(deep, deepestGroupPath, "group")).toBe(false);
    expect(canAddRule(deep, [], "group")).toBe(true);
    expect(canAddRule(chain(MAX_RULES_DEPTH - 1), deepestGroupPath.slice(1), "group")).toBe(true);
  });

  it("blocks adds that would exceed the node limit", () => {
    const full = Array.from({ length: MAX_RULES_NODES - 1 }, () => createLeafRule("device"));
    expect(canAddRule(full, [], "condition")).toBe(true);
    expect(canAddRule(full, [], "group")).toBe(false);
    expect(canAddRule([...full, createLeafRule("device")], [], "condition")).toBe(false);
  });
});

describe("completeness", () => {
  it("flags blank leaves and empty groups", () => {
    expect(hasIncompleteRules([createLeafRule("sender_equals")])).toBe(true);
    expect(hasIncompleteRules([{ type: "and", rules: [] }])).toBe(true);
    expect(hasIncompleteRules([{ type: "body_keyword", match: "any", keywords: ["a", ""] }])).toBe(
      true,
    );
    expect(hasIncompleteRules([createLeafRule("device")])).toBe(true);
    expect(hasIncompleteRules(nested)).toBe(false);
    expect(hasIncompleteRules([])).toBe(false);
  });
});

describe("serialization", () => {
  it("emits canonical API payloads and drops unknown keys", () => {
    const messy = [
      { value: "x", type: "sender_prefix", extra: 1 },
      { rules: [{ keywords: ["a"], match: "all", type: "body_keyword" }], type: "or" },
    ] as unknown as StreamRule[];
    expect(JSON.stringify(serializeRules(messy))).toBe(
      '[{"type":"sender_prefix","value":"x"},{"type":"or","rules":[{"type":"body_keyword","match":"all","keywords":["a"]}]}]',
    );
  });

  it("assigns unique keys that never reach the API payload", () => {
    const keys = JSON.stringify(nested.map((rule) => rule.key));
    expect(new Set(JSON.parse(keys)).size).toBe(2);
    expect(JSON.stringify(serializeRules(nested))).not.toContain("key");
  });

  it("compares rule trees structurally", () => {
    expect(rulesEqual(nested, toDraftRules(nestedApi))).toBe(true);
    expect(rulesEqual(nested, nestedApi)).toBe(true);
    expect(rulesEqual(nested, removeRuleAt(nested, [0]))).toBe(false);
  });
});

describe("keyword editing", () => {
  const rule = toDraftRules([
    { type: "body_keyword", match: "any", keywords: ["a", "b"] },
  ])[0] as DraftKeywordRule;

  it("keeps stable keys when removing and editing keywords", () => {
    const [first, second] = rule.keywordKeys;
    const removed = removeKeywordAt(rule, 0);
    expect(removed.keywords).toEqual(["b"]);
    expect(removed.keywordKeys).toEqual([second]);
    expect(setKeywordAt(removed, 0, "bee").keywordKeys).toEqual([second]);
    const added = addKeyword(removed);
    expect(added.keywords).toEqual(["b", ""]);
    expect(added.keywordKeys[0]).toBe(second);
    expect(added.keywordKeys[1]).not.toBe(first);
    expect(serializeRules([added])).toEqual([
      { type: "body_keyword", match: "any", keywords: ["b", ""] },
    ]);
  });
});

describe("conditionsRequiredMessage", () => {
  it("requires conditions for rules and hybrid streams but not AI streams", () => {
    expect(conditionsRequiredMessage("rules", [])).toBe(CONDITIONS_REQUIRED_MESSAGE);
    expect(conditionsRequiredMessage("hybrid", [])).toBe(CONDITIONS_REQUIRED_MESSAGE);
    expect(conditionsRequiredMessage("ai", [])).toBeNull();
    expect(conditionsRequiredMessage("rules", nestedApi)).toBeNull();
  });

  it("counts an empty group as incomplete so it still blocks saving", () => {
    expect(hasIncompleteRules(toDraftRules([{ type: "and", rules: [] }]))).toBe(true);
  });
});
