import { describe, expect, it } from "vitest";
import { makeMessagePage, makeStream } from "../test/streams-fixtures";
import { reconcileMessages, startAccumulating } from "./accumulate-pages";
import { isBackfillActive, pickFresherStream } from "./backfill";
import { buildCreateBody, buildPatchBody, buildPreviewBody, draftFromStream } from "./stream-body";

describe("backfill helpers", () => {
  it("treats pending and running as active", () => {
    expect(isBackfillActive("pending")).toBe(true);
    expect(isBackfillActive("running")).toBe(true);
    expect(isBackfillActive("completed")).toBe(false);
    expect(isBackfillActive("failed")).toBe(false);
  });

  it("prefers polled data unless the loaded stream is newer", () => {
    const loaded = makeStream({ backfill_status: "pending" });
    const polled = makeStream({ backfill_status: "completed" });
    expect(pickFresherStream(loaded, polled)).toBe(polled);
    expect(pickFresherStream(loaded, null)).toBe(loaded);
    expect(pickFresherStream(loaded, makeStream({ id: "other" }))).toBe(loaded);
    const edited = makeStream({ version: 2, backfill_status: "pending" });
    expect(pickFresherStream(edited, polled)).toBe(edited);
    const touched = makeStream({ updated_at: "2026-12-05T00:00:00.000Z" });
    expect(pickFresherStream(touched, polled)).toBe(touched);
  });
});

describe("stream bodies", () => {
  const stream = makeStream({ name: "A", rules_json: [{ type: "sender_equals", value: "x" }] });

  it("builds create and preview payloads from a draft", () => {
    const draft = { ...draftFromStream(null), name: "  New  ", rules: stream.rules_json };
    expect(buildCreateBody(draft)).toEqual({
      name: "New",
      mode: "rules",
      rules_json: [{ type: "sender_equals", value: "x" }],
    });
    expect(buildPreviewBody(draft, 200)).toEqual({
      mode: "rules",
      rules_json: [{ type: "sender_equals", value: "x" }],
      limit: 200,
    });
  });

  it("patches only what changed", () => {
    const base = draftFromStream(stream);
    expect(buildPatchBody(stream, base)).toEqual({});
    expect(buildPatchBody(stream, { ...base, name: "B" })).toEqual({ name: "B" });
    expect(
      buildPatchBody(stream, { ...base, rules: [{ type: "sender_equals", value: "y" }] }),
    ).toEqual({ rules_json: [{ type: "sender_equals", value: "y" }] });
  });
});

describe("reconcileMessages", () => {
  it("appends a fetched page once and tracks the cursor", () => {
    const first = makeMessagePage(["a", "b"], "c1");
    const second = makeMessagePage(["c"], null);
    let state = startAccumulating(first);
    state = reconcileMessages(state, first, second);
    expect(state.messages.map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(state.nextCursor).toBeNull();
    expect(reconcileMessages(state, first, second)).toBe(state);
  });

  it("skips duplicate ids across pages", () => {
    const first = makeMessagePage(["a", "b"], "c1");
    const state = reconcileMessages(
      startAccumulating(first),
      first,
      makeMessagePage(["b", "c"], null),
    );
    expect(state.messages.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("resets when the loader page changes and does not re-merge the old fetch", () => {
    const first = makeMessagePage(["a"], "c1");
    const second = makeMessagePage(["b"], null);
    const merged = reconcileMessages(startAccumulating(first), first, second);
    const refreshed = makeMessagePage(["a", "z"], "c9");
    const reset = reconcileMessages(merged, refreshed, second);
    expect(reset.messages.map((m) => m.id)).toEqual(["a", "z"]);
    expect(reset.nextCursor).toBe("c9");
  });
});
