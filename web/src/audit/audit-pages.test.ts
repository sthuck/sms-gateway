import { describe, expect, it } from "vitest";
import type { AuditEntryList } from "../api/types";
import { makeAuditEntry } from "../test/streams-fixtures";
import {
  markAuditRequested,
  nextAuditCursor,
  startAuditPages,
  syncAuditPages,
  visibleEntries,
} from "./audit-pages";

const page = (ids: string[], next: string | null): AuditEntryList => ({
  entries: ids.map((id) => makeAuditEntry({ id })),
  next_cursor: next,
});
const ids = (state: ReturnType<typeof startAuditPages>, base: AuditEntryList) =>
  visibleEntries(state, base).map((entry) => entry.id);

describe("audit pages", () => {
  it("appends a requested page once and tracks the cursor", () => {
    const first = page(["a", "b"], "c2");
    const second = page(["c"], null);
    const state = syncAuditPages(markAuditRequested(startAuditPages(first)), first, second);
    expect(ids(state, first)).toEqual(["a", "b", "c"]);
    expect(nextAuditCursor(state, first)).toBeNull();
    expect(syncAuditPages(state, first, second)).toBe(state);
  });

  it("skips duplicate ids across pages", () => {
    const first = page(["a", "b"], "c2");
    const state = syncAuditPages(
      markAuditRequested(startAuditPages(first)),
      first,
      page(["b", "c"], null),
    );
    expect(ids(state, first)).toEqual(["a", "b", "c"]);
  });

  it("starts over when the first page changes and ignores a late result for the old one", () => {
    const first = page(["a"], "c1");
    const requested = markAuditRequested(startAuditPages(first));
    const reloaded = page(["x", "y"], "c9");
    const stale = page(["late"], null);

    const state = syncAuditPages(requested, reloaded, stale);

    expect(ids(state, reloaded)).toEqual(["x", "y"]);
    expect(nextAuditCursor(state, reloaded)).toBe("c9");
  });
});
