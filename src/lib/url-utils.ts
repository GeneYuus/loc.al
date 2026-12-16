/**
 * Framework-free URL parameter decoding & username normalization helpers.
 * Safe for Server Components, Client Components, API Routes, and BullMQ workers.
 */

/**
 * Safely decodes a URL path segment without throwing `URIError` on malformed
 * percent-encoding sequences (e.g., `100%-channel` or `%E0%A4%A`).
 */
export function safeDecodeParam(value: string): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Normalizes a user handle/param by decoding safely, trimming whitespace,
 * stripping any leading `@` characters, and lowercasing.
 */
export function normalizeUsernameParam(value: string): string {
  return safeDecodeParam(value).trim().replace(/^@+/, "").toLowerCase();
}
