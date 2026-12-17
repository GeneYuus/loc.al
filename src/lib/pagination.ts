/**
 * Shared URL-synced pagination helpers for enumerated web navigation (`?page=N`).
 * Keeps page 1 clean (omits `?page=1` unless explicitly requested) while ensuring
 * `?page=2`, `?page=3`, etc. are deterministic, bookmarkable, and Back-button safe.
 */

export const DEFAULT_GRID_PAGE_SIZE = 24;

export function parsePageParam(raw: string | null | undefined): number {
  if (!raw) return 1;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 10_000);
}

export interface PaginatedSlice<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export function paginateItems<T>(
  allItems: readonly T[],
  requestedPage: number,
  pageSize = DEFAULT_GRID_PAGE_SIZE
): PaginatedSlice<T> {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const totalItems = allItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage || 1)), totalPages);
  const startIndex = (page - 1) * safePageSize;
  const endIndex = Math.min(totalItems, startIndex + safePageSize);

  return {
    items: allItems.slice(startIndex, endIndex),
    page,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
    hasPrev: page > 1,
    hasNext: page < totalPages,
  };
}

export type PageRangeToken = number | "ellipsis";

/**
 * Generates a compact, Are.na-quiet enumerated page list such as:
 * [1, "ellipsis", 4, 5, 6, "ellipsis", 12]
 */
export function buildPageRange(
  currentPage: number,
  totalPages: number,
  siblingCount = 1
): PageRangeToken[] {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const safeCurrent = Math.min(Math.max(1, Math.floor(currentPage)), safeTotal);

  if (safeTotal <= 5 + siblingCount * 2) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }

  const tokens: PageRangeToken[] = [1];
  const leftSibling = Math.max(2, safeCurrent - siblingCount);
  const rightSibling = Math.min(safeTotal - 1, safeCurrent + siblingCount);

  if (leftSibling > 2) {
    tokens.push("ellipsis");
  }

  for (let p = leftSibling; p <= rightSibling; p += 1) {
    tokens.push(p);
  }

  if (rightSibling < safeTotal - 1) {
    tokens.push("ellipsis");
  }

  tokens.push(safeTotal);
  return tokens;
}

export function buildUrlWithParams(
  pathname: string,
  updates: Record<string, string | number | null | undefined>
): string;
export function buildUrlWithParams(
  pathname: string,
  currentParams: URLSearchParams | Readonly<URLSearchParams>,
  updates: Record<string, string | number | null | undefined>
): string;
export function buildUrlWithParams(
  pathname: string,
  second:
    | URLSearchParams
    | Readonly<URLSearchParams>
    | Record<string, string | number | null | undefined>,
  third?: Record<string, string | number | null | undefined>
): string {
  const hasBaseParams = third !== undefined;
  const next = hasBaseParams
    ? new URLSearchParams(
        (second as URLSearchParams | Readonly<URLSearchParams>).toString()
      )
    : new URLSearchParams();
  const updates = (hasBaseParams ? third : second) as Record<
    string,
    string | number | null | undefined
  >;
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined || value === "") {
      next.delete(key);
    } else {
      next.set(key, String(value));
    }
  }
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function buildCanonicalBlockId(input: {
  localBlockId?: string | null;
  arenaBlockId?: number | null;
}): string | null {
  if (input.localBlockId && input.localBlockId.trim()) {
    return input.localBlockId.trim();
  }
  if (
    typeof input.arenaBlockId === "number" &&
    Number.isInteger(input.arenaBlockId) &&
    input.arenaBlockId > 0
  ) {
    return `arena-${input.arenaBlockId}`;
  }
  return null;
}

export function parseArenaBlockPermalinkId(id: string): number | null {
  const match = /^arena-(\d{1,12})$/.exec(id.trim());
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Builds a query-preserving hash URL for opening an overlay BlockLightbox without
 * changing `window.location.pathname` or `window.location.search`.
 */
export function buildLightboxHashUrl(
  pathname: string,
  search: string,
  canonicalBlockId: string
): string {
  const safePath = pathname && pathname.startsWith("/") ? pathname : "/";
  const normalizedSearch = search
    ? search.startsWith("?")
      ? search
      : `?${search}`
    : "";
  return `${safePath}${normalizedSearch}#block=${encodeURIComponent(canonicalBlockId)}`;
}

