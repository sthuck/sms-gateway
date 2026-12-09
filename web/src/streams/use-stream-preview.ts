import { useCallback, useState } from "react";
import { ApiError } from "../api/client";
import type { PreviewStreamResponse, ProblemFieldError } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { config } from "../config";
import { previewStream } from "./api";
import { fieldErrorsFromError } from "./error-paths";
import { createLatestWinsDebouncer } from "./latest-wins";
import { hasIncompleteRules } from "./rules";
import { buildPreviewBody, type StreamDraft } from "./stream-body";

export type PreviewPhase = "empty" | "incomplete" | "ready" | "error";

export type PreviewState = {
  phase: PreviewPhase;
  /** A newer request is queued or in flight; `data` may be from an older draft. */
  pending: boolean;
  data: PreviewStreamResponse | null;
  message: string | null;
  errors: ProblemFieldError[];
};

const EMPTY: PreviewState = {
  phase: "empty",
  pending: false,
  data: null,
  message: null,
  errors: [],
};
const INCOMPLETE: PreviewState = { ...EMPTY, phase: "incomplete" };

function failureState(previous: PreviewState, error: unknown): PreviewState {
  const errors = fieldErrorsFromError(error);
  const message = error instanceof ApiError ? error.message : "Preview failed.";
  return {
    phase: "error",
    pending: false,
    data: errors.length > 0 ? null : previous.data,
    message,
    errors,
  };
}

/**
 * Debounced, latest-wins preview driven from change handlers (call `schedulePreview` with the
 * next draft). Attach `cancelOnUnmountRef` to any element to drop pending work when it unmounts.
 */
export function useStreamPreview(initial: PreviewStreamResponse | null) {
  const { api } = useAuth();
  const [state, setState] = useState<PreviewState>(
    initial ? { ...EMPTY, phase: "ready", data: initial } : EMPTY,
  );

  const [debouncer] = useState(() =>
    createLatestWinsDebouncer<PreviewStreamResponse>({
      delayMs: config.streamPreviewDebounceMs,
      onPending: () => setState((prev) => ({ ...prev, pending: true })),
      onResult: (data) =>
        setState({ phase: "ready", pending: false, data, message: null, errors: [] }),
      onError: (error) => setState((prev) => failureState(prev, error)),
    }),
  );

  const schedulePreview = (draft: StreamDraft) => {
    if (draft.rules.length === 0) {
      debouncer.cancel();
      setState(EMPTY);
    } else if (hasIncompleteRules(draft.rules)) {
      debouncer.cancel();
      setState(INCOMPLETE);
    } else {
      debouncer.schedule(() =>
        previewStream(api, buildPreviewBody(draft, config.streamPreviewLimit)),
      );
    }
  };

  const cancelOnUnmountRef = useCallback(() => () => debouncer.cancel(), [debouncer]);

  return { state, schedulePreview, cancelOnUnmountRef };
}
