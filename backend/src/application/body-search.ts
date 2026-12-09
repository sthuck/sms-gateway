/**
 * Shared decrypt-then-filter body search (ADR 0002).
 * Used by inbox `GET /v1/messages?q=` and owner stream
 * `GET /v1/streams/{id}/messages?q=`.
 */

/** Max ciphertext rows fetched+decrypted per request when `q` is set. */
export const MAX_MESSAGE_SEARCH_SCAN = 500;
/** Wall-clock budget for decrypt-then-filter when `q` is set. */
export const MESSAGE_SEARCH_BUDGET_MS = 2_000;
export const MAX_MESSAGE_SEARCH_QUERY_LEN = 200;

export type BodySearchScanResult<TMatch, TRow> = {
  /** Matches collected so far; length may be `limit + 1` when more matches remain. */
  matched: TMatch[];
  lastScanned: TRow | undefined;
  hitBudget: boolean;
};

/**
 * Decrypt rows in order, keep those whose body contains `qLower` (or all rows
 * when `qLower` is empty). Stops early on wall-clock budget when searching.
 */
export async function scanDecryptFilter<TRow, TMatch>(options: {
  rows: TRow[];
  limit: number;
  /** Lowercased trimmed query; empty string means match every decoded body. */
  qLower: string;
  budgetMs: number;
  decode: (row: TRow) => Promise<string>;
  toMatch: (row: TRow, body: string) => TMatch;
  /** Optional clock (epoch ms) for deterministic budget tests. */
  now?: () => number;
}): Promise<BodySearchScanResult<TMatch, TRow>> {
  const { rows, limit, qLower, budgetMs, decode, toMatch } = options;
  const clock = options.now ?? Date.now;
  const hasText = qLower.length > 0;
  const matched: TMatch[] = [];
  let lastScanned: TRow | undefined;
  let hitBudget = false;
  const startedAt = clock();

  for (const row of rows) {
    if (hasText && clock() - startedAt >= budgetMs) {
      hitBudget = true;
      break;
    }
    lastScanned = row;
    const body = await decode(row);
    if (hasText && !body.toLowerCase().includes(qLower)) {
      continue;
    }
    matched.push(toMatch(row, body));
    if (matched.length > limit) {
      break;
    }
  }

  return { matched, lastScanned, hitBudget };
}

export type BodySearchCursorSource<TMatch, TRow> =
  { kind: "match"; match: TMatch } | { kind: "scanned"; row: TRow };

/**
 * Decide whether another page may exist and which row should seed `next_cursor`.
 * When the scan/time budget ends with fewer than `limit` matches, continue past
 * the last scanned candidate (never 5xx).
 */
export function resolveBodySearchPage<TMatch, TRow>(options: {
  matched: TMatch[];
  lastScanned: TRow | undefined;
  hitBudget: boolean;
  /** True when the repository returned a full scan window (`rows.length === maxScan`). */
  hitScanCap: boolean;
  limit: number;
  /** Only apply budget/scan-cap continuation when a non-empty `q` was used. */
  hasText: boolean;
}): {
  page: TMatch[];
  cursorSource: BodySearchCursorSource<TMatch, TRow> | null;
} {
  const { matched, lastScanned, hitBudget, hitScanCap, limit, hasText } = options;
  const page = matched.length > limit ? matched.slice(0, limit) : matched;
  const hasMoreMatches = matched.length > limit;
  const hitCap = hasText && (hitScanCap || hitBudget);
  const hasMore = hasMoreMatches || hitCap;

  if (!hasMore) {
    return { page, cursorSource: null };
  }
  if (page.length > 0 && hasMoreMatches) {
    return { page, cursorSource: { kind: "match", match: page[page.length - 1]! } };
  }
  if (hitCap && lastScanned) {
    return { page, cursorSource: { kind: "scanned", row: lastScanned } };
  }
  if (page.length > 0) {
    return { page, cursorSource: { kind: "match", match: page[page.length - 1]! } };
  }
  return { page, cursorSource: null };
}
