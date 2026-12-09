import { ApiError } from "../api/client";
import type { ProblemFieldError, StreamRule } from "../api/types";
import type { RulePath } from "./rules";

export type FieldErrorMap = ReadonlyMap<string, readonly string[]>;

export const NAME_PATH = "name";
export const RULES_ROOT_PATH = "rules_json";
/** The API reports a missing or empty rule set at `rules` as well as at `rules_json`. */
const RULES_ALIAS_PATH = "rules";

/** Map aliases onto the path the builder renders inline errors at. */
export function canonicalErrorPath(path: string): string {
  return path === RULES_ALIAS_PATH ? RULES_ROOT_PATH : path;
}

/** API path of the rule node at `path`, e.g. `[0, 1]` -> `rules_json[0].rules[1]`. */
export function ruleNodePath(path: RulePath): string {
  return path.reduce<string>(
    (acc, index, depth) => `${acc}${depth === 0 ? "" : ".rules"}[${index}]`,
    RULES_ROOT_PATH,
  );
}

export function ruleFieldPath(path: RulePath, field: string): string {
  return `${ruleNodePath(path)}.${field}`;
}

export function groupFieldErrors(errors: readonly ProblemFieldError[]): FieldErrorMap {
  const map = new Map<string, string[]>();
  for (const { path: rawPath, message } of errors) {
    const path = canonicalErrorPath(rawPath);
    const existing = map.get(path);
    if (existing) existing.push(message);
    else map.set(path, [message]);
  }
  return map;
}

export function errorsAt(map: FieldErrorMap, path: string): readonly string[] {
  return map.get(path) ?? [];
}

/** Field errors carried by a 400 problem+json response; empty for every other error. */
export function fieldErrorsFromError(error: unknown): ProblemFieldError[] {
  if (!(error instanceof ApiError)) return [];
  return error.problem?.errors ?? [];
}

function collectRulePaths(rules: readonly StreamRule[], parent: RulePath, into: Set<string>): void {
  rules.forEach((rule, index) => {
    const path = [...parent, index];
    const node = ruleNodePath(path);
    into.add(node);
    into.add(`${node}.type`);
    switch (rule.type) {
      case "and":
      case "or":
        into.add(`${node}.rules`);
        collectRulePaths(rule.rules, path, into);
        break;
      case "sender_equals":
      case "sender_prefix":
        into.add(`${node}.value`);
        break;
      case "sender_regex":
      case "body_regex":
        into.add(`${node}.pattern`);
        break;
      case "body_keyword":
        into.add(`${node}.match`);
        into.add(`${node}.keywords`);
        rule.keywords.forEach((_, i) => into.add(`${node}.keywords[${i}]`));
        break;
      case "device":
        into.add(`${node}.device_id`);
        break;
      case "sim_slot":
        into.add(`${node}.slot`);
        break;
    }
  });
}

/** Paths where the builder renders an inline error for the given draft. */
export function renderedErrorPaths(rules: readonly StreamRule[]): Set<string> {
  const paths = new Set<string>([NAME_PATH, RULES_ROOT_PATH]);
  collectRulePaths(rules, [], paths);
  return paths;
}

/** Errors with no matching inline field (e.g. unknown keys), to show in a summary instead. */
export function unplacedErrors(
  errors: readonly ProblemFieldError[],
  rules: readonly StreamRule[],
): ProblemFieldError[] {
  const rendered = renderedErrorPaths(rules);
  return errors.filter((error) => !rendered.has(canonicalErrorPath(error.path)));
}

export function mergeFieldErrors(...lists: (readonly ProblemFieldError[])[]): ProblemFieldError[] {
  const seen = new Set<string>();
  const merged: ProblemFieldError[] = [];
  for (const error of lists.flat()) {
    const key = `${error.path}\u0000${error.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(error);
    }
  }
  return merged;
}
