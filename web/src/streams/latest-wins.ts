export type LatestWinsOptions<T> = {
  delayMs: number;
  onPending: () => void;
  onResult: (value: T) => void;
  onError: (error: unknown) => void;
};

export type LatestWinsDebouncer<T> = {
  /** Replace any queued or in-flight task; only the newest task's outcome is delivered. */
  schedule: (task: () => Promise<T>) => void;
  /** Drop the queued task and ignore any in-flight outcome. Safe to call repeatedly. */
  cancel: () => void;
};

export function createLatestWinsDebouncer<T>(
  options: LatestWinsOptions<T>,
): LatestWinsDebouncer<T> {
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  return {
    schedule(task) {
      generation += 1;
      const token = generation;
      clearTimer();
      options.onPending();
      timer = setTimeout(() => {
        timer = undefined;
        void (async () => task())().then(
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
      generation += 1;
      clearTimer();
    },
  };
}
