import type {
  BlockType,
  SearchOriginFilter,
  SearchTypeFilter,
} from "@/lib/types";

export const VALID_BLOCK_TYPES: readonly BlockType[] = [
  "Image",
  "Text",
  "Link",
  "Attachment",
  "Media",
  "Channel",
];

export interface ParsedSearchQuery {
  q: string;
  type: SearchTypeFilter;
  origin: SearchOriginFilter;
  limit: number;
}

/**
 * Strips NUL and non-printable control characters and bounds length so
 * user-supplied search queries are always safe to bind into PostgreSQL.
 */
export function sanitizeSearchInput(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * Escapes PostgreSQL LIKE/ILIKE metacharacters (`\`, `%`, `_`) so arbitrary
 * user punctuation is matched literally instead of as wildcards.
 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function buildContainsLikePattern(raw: string): string {
  return `%${escapeLikePattern(raw)}%`;
}

export function parseSearchType(
  raw: string | null | undefined
): SearchTypeFilter {
  if (!raw) return "All";
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "user" || trimmed.toLowerCase() === "users") {
    return "User";
  }
  if ((VALID_BLOCK_TYPES as readonly string[]).includes(trimmed)) {
    return trimmed as BlockType;
  }
  return "All";
}

export function parseSearchOrigin(
  raw: string | null | undefined
): SearchOriginFilter {
  if (!raw) return "All";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "local") return "local";
  if (
    normalized === "arena_bridged" ||
    normalized === "bridged" ||
    normalized === "arena"
  ) {
    return "arena_bridged";
  }
  return "All";
}

export function parseSearchParams(
  searchParams: URLSearchParams
): ParsedSearchQuery {
  const q = sanitizeSearchInput(searchParams.get("q"));
  const type = parseSearchType(searchParams.get("type"));
  const origin = parseSearchOrigin(searchParams.get("origin"));
  const rawLimit = Number(searchParams.get("limit") ?? 24);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 60)
    : 24;

  return { q, type, origin, limit };
}
