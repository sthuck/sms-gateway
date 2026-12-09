import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLatestWinsDebouncer } from "./latest-wins";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const onPending = vi.fn();
  const onResult = vi.fn();
  const onError = vi.fn();
  const debouncer = createLatestWinsDebouncer<string>({
    delayMs: 300,
    onPending,
    onResult,
    onError,
  });
  return { debouncer, onPending, onResult, onError };
}

describe("createLatestWinsDebouncer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs only the last task scheduled within the delay", async () => {
    const { debouncer, onResult, onPending } = setup();
    const first = vi.fn().mockResolvedValue("first");
    const second = vi.fn().mockResolvedValue("second");
    debouncer.schedule(first);
    await vi.advanceTimersByTimeAsync(200);
    debouncer.schedule(second);
    await vi.advanceTimersByTimeAsync(299);
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledExactlyOnceWith("second");
    expect(onPending).toHaveBeenCalledTimes(2);
  });

  it("ignores a stale response that resolves after a newer request", async () => {
    const { debouncer, onResult } = setup();
    const slow = deferred<string>();
    const fast = deferred<string>();
    debouncer.schedule(() => slow.promise);
    await vi.advanceTimersByTimeAsync(300);
    debouncer.schedule(() => fast.promise);
    await vi.advanceTimersByTimeAsync(300);

    fast.resolve("fast");
    await vi.advanceTimersByTimeAsync(0);
    slow.resolve("slow");
    await vi.advanceTimersByTimeAsync(0);

    expect(onResult).toHaveBeenCalledExactlyOnceWith("fast");
  });

  it("ignores an in-flight response once a newer edit is scheduled", async () => {
    const { debouncer, onResult } = setup();
    const inFlight = deferred<string>();
    debouncer.schedule(() => inFlight.promise);
    await vi.advanceTimersByTimeAsync(300);
    debouncer.schedule(() => Promise.resolve("next"));
    inFlight.resolve("old");
    await vi.advanceTimersByTimeAsync(0);
    expect(onResult).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(onResult).toHaveBeenCalledExactlyOnceWith("next");
  });

  it("ignores stale failures but reports the latest one", async () => {
    const { debouncer, onError } = setup();
    const stale = deferred<string>();
    debouncer.schedule(() => stale.promise);
    await vi.advanceTimersByTimeAsync(300);
    debouncer.schedule(() => Promise.reject(new Error("latest")));
    await vi.advanceTimersByTimeAsync(300);
    stale.reject(new Error("stale"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0]?.[0] as Error).message).toBe("latest");
  });

  it("cancel drops the queued task and in-flight outcomes", async () => {
    const { debouncer, onResult } = setup();
    const task = vi.fn().mockResolvedValue("x");
    debouncer.schedule(task);
    debouncer.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task).not.toHaveBeenCalled();

    const inFlight = deferred<string>();
    debouncer.schedule(() => inFlight.promise);
    await vi.advanceTimersByTimeAsync(300);
    debouncer.cancel();
    inFlight.resolve("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(onResult).not.toHaveBeenCalled();
  });

  it("aborts a superseded in-flight request", async () => {
    const { debouncer } = setup();
    const signals: AbortSignal[] = [];
    const never = () => new Promise<string>(() => {});
    debouncer.schedule((signal) => {
      signals.push(signal);
      return never();
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(signals[0]?.aborted).toBe(false);
    debouncer.schedule((signal) => {
      signals.push(signal);
      return never();
    });
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(signals[1]?.aborted).toBe(false);
    debouncer.cancel();
    expect(signals[1]?.aborted).toBe(true);
  });

  it("converts synchronous task errors into onError", async () => {
    const { debouncer, onError } = setup();
    debouncer.schedule(() => {
      throw new Error("sync");
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
