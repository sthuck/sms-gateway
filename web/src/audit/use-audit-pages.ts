import { useCallback, useState } from "react";
import { useFetcher } from "react-router-dom";
import type { AuditEntryList } from "../api/types";
import {
  markAuditRequested,
  nextAuditCursor,
  startAuditPages,
  syncAuditPages,
  visibleEntries,
} from "./audit-pages";
import { filtersToSearch, type AuditFilters } from "./filters";
import { AUDIT_MORE_ROUTE, type AuditResult } from "./loaders";

/** The loader's first page plus "Load more" pages fetched through a fetcher. */
export function useAuditPages(firstPage: AuditEntryList, filters: AuditFilters) {
  const fetcher = useFetcher<AuditResult>();
  const [loaded, setLoaded] = useState(() => startAuditPages(firstPage));

  // Adjusting state while rendering: fold the newest fetcher result into the fetched pages.
  const synced = syncAuditPages(loaded, firstPage, fetcher.data?.ok ? fetcher.data.data : null);
  if (synced !== loaded) setLoaded(synced);

  const nextCursor = nextAuditCursor(synced, firstPage);
  const { state, load } = fetcher;
  const loadMore = useCallback(() => {
    if (!nextCursor || state !== "idle") return;
    setLoaded(markAuditRequested(synced));
    const search = filtersToSearch(filters);
    search.set("cursor", nextCursor);
    load(`${AUDIT_MORE_ROUTE}?${search.toString()}`);
  }, [nextCursor, state, synced, load, filters]);

  return {
    entries: visibleEntries(synced, firstPage),
    hasMore: nextCursor !== null,
    loadingMore: state !== "idle",
    loadError: fetcher.data && !fetcher.data.ok ? fetcher.data.message : null,
    loadMore,
  };
}
