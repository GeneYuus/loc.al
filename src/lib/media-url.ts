/**
 * Client-safe URL helpers shared between server routes and browser components.
 */

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function toMediaUrl(relativePath: string | null | undefined): string | null {
  if (!relativePath) return null;
  const trimmed = relativePath.trim();
  if (!trimmed) return null;
  if (isSafeHttpUrl(trimmed)) {
    return trimmed;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }
  const cleaned = trimmed.replace(/\\/g, "/").replace(/^\/+/, "");
  return `/api/media/${cleaned
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}
