import { useCallback, useState } from "react";
import { useFetcher } from "react-router-dom";
import type { Stream } from "../api/types";
import { config } from "../config";
import { isBackfillActive, pickFresherStream } from "./backfill";
import type { FetchOutcome } from "./loaders";
import { isPollStalled, nextPollDelayMs } from "./poll-policy";
import { useInterval } from "./use-interval";
import { usePageVisible } from "./use-page-visible";

/**
 * The loaded stream, refreshed by polling `GET /v1/streams/{id}` while its backfill is active.
 * Polling backs off, pauses in background tabs and stops when the stream is gone or the poll
 * budget is spent (`stalled`, resumable with `resume`).
 */
export function useStreamStatus(loaded: Stream) {
  const fetcher = useFetcher<FetchOutcome<Stream>>();
  const { load } = fetcher;
  const [attempts, setAttempts] = useState(0);
  const visible = usePageVisible();

  const outcome = fetcher.data;
  const stream = pickFresherStream(loaded, outcome?.ok ? outcome.data : null);
  const gone = outcome?.ok === false && outcome.status === 404;
  const inputs = { active: isBackfillActive(stream.backfill_status), gone, attempts };

  const statusUrl = `/streams/${encodeURIComponent(loaded.id)}/status`;
  const poll = useCallback(() => {
    setAttempts((count) => count + 1);
    load(statusUrl);
  }, [load, statusUrl]);

  useInterval(poll, nextPollDelayMs({ ...inputs, visible, baseMs: config.streamPollIntervalMs }));

  const resume = () => {
    setAttempts(0);
    load(statusUrl);
  };

  return {
    stream,
    gone,
    stalled: isPollStalled(inputs),
    lastPollFailed: outcome?.ok === false && !gone,
    resume,
  };
}
