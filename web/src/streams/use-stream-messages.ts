import { useState } from "react";
import { useFetcher } from "react-router-dom";
import type { StreamMessageList } from "../api/types";
import {
  markRequested,
  nextCursorOf,
  startPages,
  syncPages,
  visibleMessages,
} from "./accumulate-pages";
import type { FetchOutcome } from "./loaders";

/** First loader page plus "load more" pages fetched through a fetcher against the resource route. */
export function useStreamMessages(streamId: string, firstPage: StreamMessageList) {
  const fetcher = useFetcher<FetchOutcome<StreamMessageList>>();
  const [loaded, setLoaded] = useState(() => startPages(firstPage));

  // Adjusting state while rendering (React's "derive from props" pattern): fold the newest
  // fetcher result and a refreshed loader page into the fetched pages, never the visible list.
  const synced = syncPages(loaded, firstPage, fetcher.data?.ok ? fetcher.data.data : null);
  if (synced !== loaded) setLoaded(synced);

  const nextCursor = nextCursorOf(synced, firstPage);
  const loadMore = () => {
    if (!nextCursor || fetcher.state !== "idle") return;
    setLoaded(markRequested(synced));
    const params = new URLSearchParams({ cursor: nextCursor });
    fetcher.load(`/streams/${encodeURIComponent(streamId)}/messages?${params.toString()}`);
  };

  return {
    messages: visibleMessages(synced, firstPage),
    hasMore: nextCursor !== null,
    loadingMore: fetcher.state !== "idle",
    loadError: fetcher.data && !fetcher.data.ok ? fetcher.data.message : null,
    loadMore,
  };
}
