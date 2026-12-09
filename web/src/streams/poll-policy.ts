export const POLLS_PER_STEP = 5;
export const POLL_MAX_DELAY_MS = 30_000;
export const POLL_MAX_ATTEMPTS = 30;

/** Delay before poll number `attempt` (0-based): the base delay, doubling every few polls. */
export function pollDelayMs(attempt: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** Math.floor(attempt / POLLS_PER_STEP), POLL_MAX_DELAY_MS);
}

type PollInputs = {
  /** The stream's backfill is pending or running. */
  active: boolean;
  /** The stream no longer exists (404). */
  gone: boolean;
  attempts: number;
};

/** Active, still present, but out of poll budget: the worker may be stuck. */
export function isPollStalled({ active, gone, attempts }: PollInputs): boolean {
  return active && !gone && attempts >= POLL_MAX_ATTEMPTS;
}

/** Delay until the next poll, or `null` when polling should be paused or stopped. */
export function nextPollDelayMs(inputs: PollInputs & { visible: boolean; baseMs: number }) {
  const { active, gone, attempts, visible, baseMs } = inputs;
  if (!active || gone || !visible || isPollStalled(inputs)) return null;
  return pollDelayMs(attempts, baseMs);
}
