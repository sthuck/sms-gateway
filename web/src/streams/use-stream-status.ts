import { useCallback } from "react";
import { useFetcher } from "react-router-dom";
import type { Stream } from "../api/types";
import { config } from "../config";
import { isBackfillActive, pickFresherStream } from "./backfill";
import type { FetchOutcome } from "./loaders";
import { useInterval } from "./use-interval";

/** The loaded stream, refreshed by polling `GET /v1/streams/{id}` while its backfill is active. */
export function useStreamStatus(loaded: Stream): Stream {
  const fetcher = useFetcher<FetchOutcome<Stream>>();
  const { load } = fetcher;
  const polled = fetcher.data?.ok ? fetcher.data.data : null;
  const stream = pickFresherStream(loaded, polled);

  const poll = useCallback(
    () => load(`/streams/${encodeURIComponent(loaded.id)}/status`),
    [load, loaded.id],
  );
  useInterval(poll, isBackfillActive(stream.backfill_status) ? config.streamPollIntervalMs : null);

  return stream;
}
