import type { StreamMessage, StreamMessageList } from "../api/types";

/**
 * Only fetched state lives here: the loader page the "load more" pages were requested against,
 * plus those pages. The visible list is derived by `visibleMessages`.
 */
export type LoadedPages = {
  base: StreamMessageList;
  pages: StreamMessageList[];
  /** The last fetcher result already taken into account (appended or deliberately dropped). */
  consumed: StreamMessageList | null;
  /** The loader page the latest "load more" request was issued against. */
  requestedBase: StreamMessageList | null;
};

export function startPages(base: StreamMessageList): LoadedPages {
  return { base, pages: [], consumed: null, requestedBase: null };
}

export function visibleMessages(state: LoadedPages, base: StreamMessageList): StreamMessage[] {
  const seen = new Set<string>();
  const messages: StreamMessage[] = [];
  for (const message of [...base.messages, ...state.pages.flatMap((page) => page.messages)]) {
    if (!seen.has(message.id)) {
      seen.add(message.id);
      messages.push(message);
    }
  }
  return messages;
}

export function nextCursorOf(state: LoadedPages, base: StreamMessageList): string | null {
  const last = state.pages.at(-1);
  return last ? last.next_cursor : base.next_cursor;
}

/** Messages sort newest first by (received_at, id); `true` when `a` is not newer than `b`. */
function isNotNewer(a: StreamMessage, b: StreamMessage): boolean {
  const byTime = Date.parse(a.received_at) - Date.parse(b.received_at);
  return byTime !== 0 ? byTime < 0 : a.id <= b.id;
}

/**
 * Loaded pages stay valid after a refresh only if the new first page still reaches back to the
 * previous newest message (so new arrivals leave no gap) and more pages exist beyond it.
 */
function keepsContinuity(previous: StreamMessageList, next: StreamMessageList): boolean {
  const oldNewest = previous.messages[0];
  const newOldest = next.messages.at(-1);
  if (!oldNewest || !newOldest || next.next_cursor === null) return false;
  return isNotNewer(newOldest, oldNewest);
}

/** Tag a "load more" request with the loader page it continues from. */
export function markRequested(state: LoadedPages): LoadedPages {
  return { ...state, requestedBase: state.base };
}

/** Bring state in line with the current loader page and the latest fetcher result. */
export function syncPages(
  state: LoadedPages,
  base: StreamMessageList,
  fetched: StreamMessageList | null | undefined,
): LoadedPages {
  let current = state;
  if (current.base !== base) {
    current = { ...current, base, pages: carryPages(current, base) };
  }
  if (fetched && fetched !== current.consumed) {
    // A result requested against an older loader page continues a cursor chain that no longer
    // matches the list, so it is consumed without being appended.
    const fresh = current.requestedBase === current.base;
    current = {
      ...current,
      pages: fresh ? [...current.pages, fetched] : current.pages,
      consumed: fetched,
    };
  }
  return current;
}

/**
 * On refresh, fold everything the user had loaded into one carried page that continues after
 * the new first page, when no gap can exist between them; otherwise drop it.
 */
function carryPages(previous: LoadedPages, next: StreamMessageList): StreamMessageList[] {
  if (previous.pages.length === 0 || !keepsContinuity(previous.base, next)) return [];
  return [
    {
      messages: visibleMessages(previous, previous.base),
      next_cursor: nextCursorOf(previous, previous.base),
      limit: previous.base.limit,
      order: previous.base.order,
    },
  ];
}
