import type { AuditEntry, AuditEntryList } from "../api/types";

/**
 * Fetched "Load more" pages for the audit list. The visible list is derived by `visibleEntries`.
 * A result requested against an older first page (filters changed, or the list was reloaded) is
 * ignored, so a late response can never append entries for the wrong filters.
 */
export type AuditPages = {
  base: AuditEntryList;
  pages: AuditEntryList[];
  consumed: AuditEntryList | null;
  requestedBase: AuditEntryList | null;
};

export function startAuditPages(base: AuditEntryList): AuditPages {
  return { base, pages: [], consumed: null, requestedBase: null };
}

export function markAuditRequested(state: AuditPages): AuditPages {
  return { ...state, requestedBase: state.base };
}

export function syncAuditPages(
  state: AuditPages,
  base: AuditEntryList,
  fetched: AuditEntryList | null | undefined,
): AuditPages {
  let current = state;
  if (current.base !== base) {
    current = { ...current, base, pages: [] };
  }
  if (fetched && fetched !== current.consumed) {
    const fresh = current.requestedBase === current.base;
    current = {
      ...current,
      pages: fresh ? [...current.pages, fetched] : current.pages,
      consumed: fetched,
    };
  }
  return current;
}

export function visibleEntries(state: AuditPages, base: AuditEntryList): AuditEntry[] {
  const seen = new Set<string>();
  const entries: AuditEntry[] = [];
  for (const entry of [...base.entries, ...state.pages.flatMap((page) => page.entries)]) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      entries.push(entry);
    }
  }
  return entries;
}

export function nextAuditCursor(state: AuditPages, base: AuditEntryList): string | null {
  const last = state.pages.at(-1);
  return last ? last.next_cursor : base.next_cursor;
}
