import { describe, expect, it } from "vitest";
import type { StreamRule } from "../api/types";
import {
  appendRuleAt,
  canAddRule,
  changeGroupType,
  changeLeafType,
  countNodes,
  createGroup,
  createLeafRule,
  getRuleAt,
  hasIncompleteRules,
  maxDepth,
  removeRuleAt,
  rulesEqual,
  serializeRules,
  updateRuleAt,
  MAX_RULES_DEPTH,
  MAX_RULES_NODES,
} from "./rules";

const nested: StreamRule[] = [
  { type: "sender_equals", value: "BANK" },
  {
    type: "or",
    rules: [
      { type: "body_regex", pattern: "otp" },
      { type: "and", rules: [{ type: "sim_slot", slot: 1 }] },
    ],
  },
];

function chain(depth: number): StreamRule[] {
  let rule: StreamRule = { type: "sim_slot", slot: 0 };
  for (let level = 1; level < depth; level += 1) rule = { type: "and", rules: [rule] };
  return [rule];
}

describe("immutable updates by path", () => {
  it("reads nested nodes", () => {
    expect(getRuleAt(nested, [1, 1, 0])).toEqual({ type: "sim_slot", slot: 1 });
    expect(getRuleAt(nested, [5])).toBeUndefined();
    expect(getRuleAt(nested, [0, 0])).toBeUndefined();
  });

  it("updates a nested node without mutating the original tree", () => {
    const snapshot = structuredClone(nested);
    const next = updateRuleAt(nested, [1, 0], () => ({ type: "body_regex", pattern: "code" }));
    expect(getRuleAt(next, [1, 0])).toEqual({ type: "body_regex", pattern: "code" });
    expect(nested).toEqual(snapshot);
    expect(next[0]).toBe(nested[0]);
  });

  it("removes a node by path", () => {
    expect(removeRuleAt(nested, [1, 0])).toEqual([
      nested[0],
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
    expect(changeLeafType({ type: "sender_equals", value: "ACME" }, "sender_prefix")).toEqual({
      type: "sender_prefix",
      value: "ACME",
    });
    expect(changeLeafType({ type: "sender_regex", pattern: "^a" }, "body_regex")).toEqual({
      type: "body_regex",
      pattern: "^a",
    });
    expect(changeLeafType({ type: "sender_equals", value: "ACME" }, "sim_slot")).toEqual({
      type: "sim_slot",
      slot: 0,
    });
  });

  it("switches a group between and/or keeping children", () => {
    const group = createGroup("and");
    expect(changeGroupType(group, "or")).toEqual({ type: "or", rules: group.rules });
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

  it("compares rule trees structurally", () => {
    expect(rulesEqual(nested, structuredClone(nested))).toBe(true);
    expect(rulesEqual(nested, removeRuleAt(nested, [0]))).toBe(false);
  });
});
