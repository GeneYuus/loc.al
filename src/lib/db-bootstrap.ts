import { runStartupMigration } from "@/db/migrate";
import type { User } from "@/db/schema";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

/**
 * Generates a clean URL slug from a channel title.
 * Kept framework-free so both Next.js routes and standalone worker bundles
 * can share it without pulling in `next/*` or `server-only`.
 */
export function slugifyTitle(input: string): string {
  const base = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);

  return base || "channel";
}

/**
 * Runs idempotent startup migration + default local owner seed once per process.
 * Kept framework-free so standalone worker and migration scripts can import it
 * without depending on `next/server`.
 */
export async function ensureDbAndOwner(): Promise<User> {
  return runStartupMigration();
}
