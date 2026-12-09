import type { Stream, StreamBackfillStatus } from "../api/types";

export const BACKFILL_LABELS: Record<StreamBackfillStatus, string> = {
  pending: "Pending",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
};

export function isBackfillActive(status: StreamBackfillStatus): boolean {
  return status === "pending" || status === "running";
}

/**
 * Prefer the polled copy unless the loaded copy is strictly newer (a definition change bumps
 * `version`, and any write bumps `updated_at`).
 */
export function pickFresherStream(loaded: Stream, polled: Stream | null | undefined): Stream {
  if (!polled || polled.id !== loaded.id) return loaded;
  if (loaded.version !== polled.version) return loaded.version > polled.version ? loaded : polled;
  return Date.parse(loaded.updated_at) > Date.parse(polled.updated_at) ? loaded : polled;
}
