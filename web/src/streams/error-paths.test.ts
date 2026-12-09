import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { StreamRule } from "../api/types";
import {
  canonicalErrorPath,
  errorsAt,
  fieldErrorsFromError,
  groupFieldErrors,
  mergeFieldErrors,
  ruleFieldPath,
  ruleNodePath,
  unplacedErrors,
} from "./error-paths";

const rules: StreamRule[] = [
  { type: "body_regex", pattern: "(" },
  {
    type: "or",
    rules: [
      { type: "sender_equals", value: "a" },
      { type: "device", device_id: "x" },
    ],
  },
  { type: "body_keyword", match: "any", keywords: ["a", "b"] },
];

describe("rule paths", () => {
  it("maps index paths to API field paths", () => {
    expect(ruleNodePath([])).toBe("rules_json");
    expect(ruleNodePath([0])).toBe("rules_json[0]");
    expect(ruleNodePath([1, 1])).toBe("rules_json[1].rules[1]");
    expect(ruleFieldPath([2, 0, 3], "pattern")).toBe("rules_json[2].rules[0].rules[3].pattern");
  });
});

describe("error grouping", () => {
  it("groups messages by path", () => {
    const map = groupFieldErrors([
      { path: "rules_json[0].pattern", message: "invalid regex" },
      { path: "rules_json[0].pattern", message: "too long" },
      { path: "name", message: "required" },
    ]);
    expect(errorsAt(map, "rules_json[0].pattern")).toEqual(["invalid regex", "too long"]);
    expect(errorsAt(map, "name")).toEqual(["required"]);
    expect(errorsAt(map, "missing")).toEqual([]);
  });

  it("merges without duplicates", () => {
    const a = { path: "name", message: "required" };
    expect(mergeFieldErrors([a], [{ ...a }, { path: "mode", message: "bad" }])).toEqual([
      a,
      { path: "mode", message: "bad" },
    ]);
  });

  it("reads field errors only from API problems", () => {
    const problem = { errors: [{ path: "name", message: "required" }] };
    expect(fieldErrorsFromError(new ApiError(400, "bad", problem))).toEqual(problem.errors);
    expect(fieldErrorsFromError(new ApiError(500, "boom"))).toEqual([]);
    expect(fieldErrorsFromError(new Error("x"))).toEqual([]);
  });
});

describe("unplacedErrors", () => {
  it("keeps only errors with no inline field", () => {
    const errors = [
      { path: "rules_json[0].pattern", message: "bad" },
      { path: "rules_json[1].rules[1].device_id", message: "must be a UUID" },
      { path: "rules_json[2].keywords[1]", message: "empty" },
      { path: "rules_json[1].rules", message: "must not be empty" },
      { path: "rules_json", message: "exceeds maximum of 64 rule nodes" },
      { path: "name", message: "required" },
      { path: "rules_json[0].extra", message: "is not allowed" },
      { path: "ai_prompt", message: "too long" },
      { path: "rules_json[9].pattern", message: "stale" },
    ];
    expect(unplacedErrors(errors, rules).map((e) => e.path)).toEqual([
      "rules_json[0].extra",
      "ai_prompt",
      "rules_json[9].pattern",
    ]);
  });
});

describe("rules error alias", () => {
  it("maps `rules` onto the conditions path and treats it as placed", () => {
    expect(canonicalErrorPath("rules")).toBe("rules_json");
    expect(canonicalErrorPath("rules_json")).toBe("rules_json");
    expect(canonicalErrorPath("rules_json[0].pattern")).toBe("rules_json[0].pattern");
    const errors = [
      { path: "rules", message: "at least one rule is required" },
      { path: "rules_json", message: "must be an array" },
    ];
    expect(errorsAt(groupFieldErrors(errors), "rules_json")).toEqual([
      "at least one rule is required",
      "must be an array",
    ]);
    expect(unplacedErrors(errors, [])).toEqual([]);
  });
});
