import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { groupFieldErrors } from "../error-paths";
import { RuleEditorContext } from "../rule-editor-context";
import { serializeRules, toDraftRules, type DraftRule } from "../rules";
import { RootRuleGroup } from "./RuleGroupEditor";

function Harness({
  initial,
  onRules,
}: {
  initial: DraftRule[];
  onRules: (r: DraftRule[]) => void;
}) {
  const [rules, setRules] = useState(initial);
  onRules(rules);
  return (
    <RuleEditorContext.Provider
      value={{ rules, errors: groupFieldErrors([]), devices: [], updateRules: setRules }}
    >
      <RootRuleGroup rules={rules} />
    </RuleEditorContext.Provider>
  );
}

describe("leaf inputs apply edits to the latest node", () => {
  it("keeps both edits when keyword text and match mode change before a re-render", () => {
    let latest: DraftRule[] = [];
    render(
      <Harness
        initial={toDraftRules([{ type: "body_keyword", match: "any", keywords: ["a"] }])}
        onRules={(rules) => {
          latest = rules;
        }}
      />,
    );

    act(() => {
      fireEvent.change(screen.getByLabelText("Keyword 1"), { target: { value: "otp" } });
      fireEvent.change(screen.getByLabelText("Keyword match mode"), { target: { value: "all" } });
    });

    expect(serializeRules(latest)).toEqual([
      { type: "body_keyword", match: "all", keywords: ["otp"] },
    ]);
  });

  it("keeps a keyword added in the same batch as a text edit", () => {
    let latest: DraftRule[] = [];
    render(
      <Harness
        initial={toDraftRules([{ type: "body_keyword", match: "any", keywords: ["a"] }])}
        onRules={(rules) => {
          latest = rules;
        }}
      />,
    );

    act(() => {
      fireEvent.change(screen.getByLabelText("Keyword 1"), { target: { value: "code" } });
      fireEvent.click(screen.getByRole("button", { name: "Add keyword" }));
    });

    expect(serializeRules(latest)).toEqual([
      { type: "body_keyword", match: "any", keywords: ["code", ""] },
    ]);
  });
});
