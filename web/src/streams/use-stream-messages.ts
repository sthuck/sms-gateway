import { useState } from "react";
import { useFetcher } from "react-router-dom";
import type { StreamMessageList } from "../api/types";
import { reconcileMessages, startAccumulating } from "./accumulate-pages";
import type { FetchOutcome } from "./loaders";

/** First loader page plus "load more" pages fetched through a fetcher against the resource route. */
export function useStreamMessages(streamId: string, firstPage: StreamMessageList) {
  const fetcher = useFetcher<FetchOutcome<StreamMessageList>>();
  const [state, setState] = useState(() => startAccumulating(firstPage));

  const fetched = fetcher.data?.ok ? fetcher.data.data : null;
  const current = reconcileMessages(state, firstPage, fetched);
  if (current !== state) setState(current);

  const loadMore = () => {
    if (!current.nextCursor || fetcher.state !== "idle") return;
    const params = new URLSearchParams({ cursor: current.nextCursor });
    fetcher.load(`/streams/${encodeURIComponent(streamId)}/messages?${params.toString()}`);
  };

  return {
    messages: current.messages,
    hasMore: current.nextCursor !== null,
    loadingMore: fetcher.state !== "idle",
    loadError: fetcher.data && !fetcher.data.ok ? fetcher.data.message : null,
    loadMore,
  };
}
