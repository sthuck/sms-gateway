import { createContext, useContext } from "react";
import type { OwnerDevice, StreamRule } from "../api/types";
import { errorsAt, type FieldErrorMap } from "./error-paths";

export type RuleEditorValue = {
  rules: StreamRule[];
  errors: FieldErrorMap;
  devices: OwnerDevice[];
  onRulesChange: (rules: StreamRule[]) => void;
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
