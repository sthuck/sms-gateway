import { createContext, useContext } from "react";
import type { OwnerDevice } from "../api/types";
import type { DraftRule } from "./rules";
import { errorsAt, type FieldErrorMap } from "./error-paths";

export type RuleEditorValue = {
  rules: DraftRule[];
  errors: FieldErrorMap;
  devices: OwnerDevice[];
  /** Apply an update to the latest rules (not the rules captured at render). */
  updateRules: (update: (rules: DraftRule[]) => DraftRule[]) => void;
};

export const RuleEditorContext = createContext<RuleEditorValue | null>(null);

export function useRuleEditor(): RuleEditorValue {
  const value = useContext(RuleEditorContext);
  if (!value) throw new Error("useRuleEditor must be used within a RuleEditorContext provider");
  return value;
}

/** Inline error messages for an API field path, plus ARIA props to wire them to the input. */
export function useFieldErrors(path: string) {
  const { errors } = useRuleEditor();
  const messages = errorsAt(errors, path);
  const errorId = `error-${path}`;
  const inputProps =
    messages.length > 0 ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return { messages, errorId, inputProps };
}
