import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createLeafRule, serializeRules } from "./rules";
import type { StreamDraft } from "./stream-body";
import { useStreamDraft } from "./use-stream-draft";

const initial = (): StreamDraft => ({ name: "", mode: "rules", rules: [] });

describe("useStreamDraft", () => {
  it("applies edits batched into one render on top of each other", () => {
    const onPreviewChange = vi.fn();
    const { result } = renderHook(() => useStreamDraft(initial, onPreviewChange));

    act(() => {
      const [, edit] = result.current;
      edit({ name: "first" });
      edit({ mode: "hybrid" });
      edit((draft) => ({ name: `${draft.name}+more` }));
    });

    expect(result.current[0]).toMatchObject({ name: "first+more", mode: "hybrid" });
  });

  it("composes functional rule updates instead of overwriting them", () => {
    const { result } = renderHook(() => useStreamDraft(initial, vi.fn()));
    act(() => {
      const [, edit] = result.current;
      edit((draft) => ({ rules: [...draft.rules, createLeafRule("sim_slot")] }));
      edit((draft) => ({ rules: [...draft.rules, createLeafRule("sim_slot")] }));
    });
    expect(serializeRules(result.current[0].rules)).toHaveLength(2);
  });

  it("notifies preview changes once per edit that changes the request, not for names", () => {
    const onPreviewChange = vi.fn();
    const { result } = renderHook(() => useStreamDraft(initial, onPreviewChange));

    act(() => result.current[1]({ name: "Renamed" }));
    expect(onPreviewChange).not.toHaveBeenCalled();

    act(() => result.current[1]({ rules: [createLeafRule("sim_slot")] }));
    expect(onPreviewChange).toHaveBeenCalledTimes(1);
    expect(onPreviewChange.mock.calls[0]?.[0].name).toBe("Renamed");

    act(() => result.current[1]({ mode: "ai" }));
    expect(onPreviewChange).toHaveBeenCalledTimes(2);
  });
});
