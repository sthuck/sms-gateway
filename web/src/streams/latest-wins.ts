export type LatestWinsOptions<T> = {
  delayMs: number;
  onPending: () => void;
  onResult: (value: T) => void;
  onError: (error: unknown) => void;
};

export type LatestWinsDebouncer<T> = {
  /**
   * Replace any queued or in-flight task; only the newest task's outcome is delivered.
   * The superseded task's `AbortSignal` is aborted so its request can stop early.
   */
  schedule: (task: (signal: AbortSignal) => Promise<T>) => void;
  /** Drop the queued task, abort the in-flight one and ignore its outcome. Safe to repeat. */
  cancel: () => void;
};

export function createLatestWinsDebouncer<T>(
  options: LatestWinsOptions<T>,
): LatestWinsDebouncer<T> {
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: AbortController | undefined;

  const supersede = () => {
    generation += 1;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    inFlight?.abort();
    inFlight = undefined;
    return generation;
  };

  return {
    schedule(task) {
      const token = supersede();
      options.onPending();
      timer = setTimeout(() => {
        timer = undefined;
        const controller = new AbortController();
        inFlight = controller;
        void (async () => task(controller.signal))().then(
          (value) => {
            if (token === generation) options.onResult(value);
          },
          (error: unknown) => {
            if (token === generation) options.onError(error);
          },
        );
      }, options.delayMs);
    },
    cancel() {
      supersede();
    },
  };
}
