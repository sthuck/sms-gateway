import { describe, expect, it } from "vitest";
import { makeMessagePage, makeStream } from "../test/streams-fixtures";
import {
  markRequested,
  nextCursorOf,
  startPages,
  syncPages,
  visibleMessages,
} from "./accumulate-pages";
import { isBackfillActive, pickFresherStream } from "./backfill";
import { toDraftRules } from "./rules";
import {
  buildCreateBody,
  buildPatchBody,
  buildPreviewBody,
  draftFromStream,
  previewKey,
} from "./stream-body";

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
    const draft = {
      ...draftFromStream(null),
      name: "  New  ",
      rules: toDraftRules(stream.rules_json),
    };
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
      buildPatchBody(stream, {
        ...base,
        rules: toDraftRules([{ type: "sender_equals", value: "y" }]),
      }),
    ).toEqual({ rules_json: [{ type: "sender_equals", value: "y" }] });
  });

  it("changes the preview key only when the preview request changes", () => {
    const base = draftFromStream(stream);
    expect(previewKey({ ...base, name: "Renamed" })).toBe(previewKey(base));
    expect(previewKey({ ...base, mode: "hybrid" })).not.toBe(previewKey(base));
    expect(
      previewKey({ ...base, rules: toDraftRules([{ type: "sender_equals", value: "z" }]) }),
    ).not.toBe(previewKey(base));
  });
});

function page(ids: string[], next: string | null, at = "2026-12-02T10:00:00.000Z") {
  return {
    ...makeMessagePage(ids, next),
    messages: ids.map((id, i) => ({
      ...makeMessagePage([id], null).messages[0]!,
      received_at: new Date(Date.parse(at) - i * 1000).toISOString(),
    })),
  };
}

const requested = (base: ReturnType<typeof page>) => markRequested(startPages(base));

const ids = (state: ReturnType<typeof startPages>, base: ReturnType<typeof page>) =>
  visibleMessages(state, base).map((m) => m.id);

describe("loaded message pages", () => {
  it("derives the list from the loader page plus fetched pages and tracks the cursor", () => {
    const first = page(["a", "b"], "c1", "2026-12-02T10:00:00.000Z");
    const second = page(["c"], null, "2026-12-02T09:00:00.000Z");
    const state = syncPages(requested(first), first, second);
    expect(ids(state, first)).toEqual(["a", "b", "c"]);
    expect(nextCursorOf(state, first)).toBeNull();
    expect(syncPages(state, first, second)).toBe(state);
    expect(state.base).toBe(first);
  });

  it("skips duplicate ids across pages", () => {
    const first = page(["a", "b"], "c1");
    const state = syncPages(requested(first), first, page(["b", "c"], null));
    expect(ids(state, first)).toEqual(["a", "b", "c"]);
  });

  it("keeps loaded pages when a refresh still reaches the previous first message", () => {
    const first = page(["a", "b"], "c1", "2026-12-02T10:00:00.000Z");
    const second = page(["c", "d"], "c2", "2026-12-02T09:00:00.000Z");
    const loaded = syncPages(requested(first), first, second);

    const refreshed = page(["new", "a"], "c1b", "2026-12-02T10:00:01.000Z");
    const state = syncPages(loaded, refreshed, second);

    expect(state.base).toBe(refreshed);
    expect(ids(state, refreshed)).toEqual(["new", "a", "b", "c", "d"]);
    expect(nextCursorOf(state, refreshed)).toBe("c2");

    const again = syncPages(state, refreshed, second);
    expect(again).toBe(state);
  });

  it("does not re-append the old fetched page after a refresh", () => {
    const first = page(["a"], "c1");
    const second = page(["z"], null, "2026-12-02T08:00:00.000Z");
    const loaded = syncPages(requested(first), first, second);
    const refreshed = page(["a"], "c1");
    const state = syncPages(loaded, refreshed, second);
    expect(ids(state, refreshed)).toEqual(["a", "z"]);
    expect(state.pages).toHaveLength(1);
  });

  it("starts over when new messages leave a gap before the loaded pages", () => {
    const first = page(["a", "b"], "c1", "2026-12-02T10:00:00.000Z");
    const second = page(["c"], null, "2026-12-02T09:00:00.000Z");
    const loaded = syncPages(requested(first), first, second);

    const gapped = page(["n1", "n2"], "cx", "2026-12-02T12:00:00.000Z");
    const state = syncPages(loaded, gapped, second);
    expect(ids(state, gapped)).toEqual(["n1", "n2"]);
    expect(nextCursorOf(state, gapped)).toBe("cx");
    expect(syncPages(state, gapped, second)).toBe(state);
  });

  it("drops loaded pages when the refreshed first page is the whole stream", () => {
    const first = page(["a"], "c1");
    const second = page(["b"], null, "2026-12-02T09:00:00.000Z");
    const loaded = syncPages(requested(first), first, second);
    const refreshed = page(["a"], null);
    expect(ids(syncPages(loaded, refreshed, second), refreshed)).toEqual(["a"]);
  });

  it("ignores a load-more result that was requested against an older first page", () => {
    const first = page(["a", "b"], "c1", "2026-12-02T10:00:00.000Z");
    const inFlight = requested(first);
    const refreshed = page(["n1", "n2"], "cx", "2026-12-02T12:00:00.000Z");
    const stale = page(["c"], null, "2026-12-02T09:00:00.000Z");

    const state = syncPages(inFlight, refreshed, stale);

    expect(ids(state, refreshed)).toEqual(["n1", "n2"]);
    expect(nextCursorOf(state, refreshed)).toBe("cx");
    expect(syncPages(state, refreshed, stale)).toBe(state);
  });

  it("appends the next result once a new request is made against the refreshed page", () => {
    const first = page(["a"], "c1", "2026-12-02T10:00:00.000Z");
    const refreshed = page(["n1", "n2"], "cx", "2026-12-02T12:00:00.000Z");
    const stale = page(["c"], null, "2026-12-02T09:00:00.000Z");
    const fresh = page(["d"], null, "2026-12-02T08:00:00.000Z");

    let state = syncPages(requested(first), refreshed, stale);
    state = syncPages(markRequested(state), refreshed, fresh);

    expect(ids(state, refreshed)).toEqual(["n1", "n2", "d"]);
  });
});
