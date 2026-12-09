import type { StreamMessage, StreamMessageList } from "../api/types";

export type AccumulatedMessages = {
  /** The loader page this state was built on; a new loader page resets accumulation. */
  base: StreamMessageList;
  /** The last fetched page already merged, to avoid merging it twice. */
  merged: StreamMessageList | null;
  messages: StreamMessage[];
  nextCursor: string | null;
};

export function startAccumulating(base: StreamMessageList): AccumulatedMessages {
  return { base, merged: null, messages: base.messages, nextCursor: base.next_cursor };
}

/** Derive the visible list from the loader page plus the latest fetched "load more" page. */
export function reconcileMessages(
  state: AccumulatedMessages,
  base: StreamMessageList,
  fetched: StreamMessageList | null | undefined,
): AccumulatedMessages {
  if (state.base !== base) return { ...startAccumulating(base), merged: fetched ?? null };
  if (!fetched || fetched === state.merged) return state;
  const current = state;
  const known = new Set(current.messages.map((m) => m.id));
  const fresh = fetched.messages.filter((m) => !known.has(m.id));
  return {
    base: current.base,
    merged: fetched,
    messages: [...current.messages, ...fresh],
    nextCursor: fetched.next_cursor,
  };
}
