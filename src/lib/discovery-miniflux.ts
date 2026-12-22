import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import {
  mirrorDiscoveryThumbnailFromUrl,
  upsertDiscoveryItem,
} from "@/lib/cache-budget";
import { decryptSecret } from "@/lib/crypto";
import { assertSafePublicUrl, SsrfBlockedError } from "@/lib/scraper";

if (typeof window !== "undefined") {
  throw new Error("discovery-miniflux.ts must never be imported in client code.");
}

export const DEFAULT_MINIFLUX_URL = "http://miniflux:8080";
const MINIFLUX_FETCH_TIMEOUT_MS = 10_000;
const MINIFLUX_DEFAULT_LIMIT = 40;

export interface ResolvedMinifluxConfig {
  enabled: boolean;
  baseUrl: string;
  customUrl: string | null;
  apiKey: string | null;
  hasUserApiKey: boolean;
  hasEnvApiKey: boolean;
  configured: boolean;
  lastSyncedAt: Date | null;
}

export function getEnvMinifluxUrl(): string {
  return process.env.MINIFLUX_URL?.trim() || DEFAULT_MINIFLUX_URL;
}

export function getEnvMinifluxApiKey(): string | null {
  const key = process.env.MINIFLUX_API_KEY?.trim() || "";
  return key.length > 0 ? key : null;
}

/**
 * Validates a Miniflux base URL:
 * - Allows the internal Jellyserve Docker service `http://miniflux:8080` (or exact server `MINIFLUX_URL` env var).
 * - Blocks loopback (`127.0.0.1`, `localhost`, `::1`) and cloud metadata (`169.254.169.254`).
 * - Enforces `assertSafePublicUrl` on any other custom user-supplied URL.
 */
export async function validateMinifluxBaseUrl(
  rawUrl: string
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Miniflux URL must be a valid http:// or https:// URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Miniflux URL must use http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Miniflux URL must not contain embedded credentials.");
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host === "169.254.169.254" ||
    host.startsWith("127.") ||
    host.startsWith("169.254.")
  ) {
    throw new SsrfBlockedError(
      `Blocked Miniflux host "${host}". Loopback and link-local metadata endpoints are not allowed.`
    );
  }

  const normalized = parsed.origin + parsed.pathname.replace(/\/+$/, "");
  const envUrl = getEnvMinifluxUrl().replace(/\/+$/, "");

  // Allow explicit internal Docker Miniflux hostname or exact admin-configured env endpoint
  if (host === "miniflux" || normalized === envUrl) {
    return normalized;
  }

  // Any other custom URL must resolve strictly to a public IP
  await assertSafePublicUrl(normalized);
  return normalized;
}

export async function resolveMinifluxConfigForUser(
  userId: string
): Promise<ResolvedMinifluxConfig> {
  const [pref] = await db
    .select({
      minifluxEnabled: userPreferences.minifluxEnabled,
      minifluxUrl: userPreferences.minifluxUrl,
      minifluxApiKeyEnc: userPreferences.minifluxApiKeyEnc,
      minifluxLastSyncedAt: userPreferences.minifluxLastSyncedAt,
    })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);

  const envApiKey = getEnvMinifluxApiKey();
  let userApiKey: string | null = null;
  if (pref?.minifluxApiKeyEnc) {
    try {
      const decrypted = decryptSecret(pref.minifluxApiKeyEnc).trim();
      if (decrypted.length > 0) userApiKey = decrypted;
    } catch {
      userApiKey = null;
    }
  }

  const customUrl = pref?.minifluxUrl?.trim() || null;
  const baseUrl = (customUrl || getEnvMinifluxUrl()).replace(/\/+$/, "");
  const apiKey = userApiKey || envApiKey;

  return {
    enabled: Boolean(pref?.minifluxEnabled),
    baseUrl,
    customUrl,
    apiKey,
    hasUserApiKey: Boolean(userApiKey),
    hasEnvApiKey: Boolean(envApiKey),
    configured: Boolean(apiKey && baseUrl),
    lastSyncedAt: pref?.minifluxLastSyncedAt ?? null,
  };
}

interface MinifluxApiEntry {
  id: number;
  title?: string;
  url?: string;
  author?: string;
  content?: string;
  published_at?: string;
  enclosures?: Array<{
    url?: string;
    mime_type?: string;
  }>;
  feed?: {
    id?: number;
    title?: string;
    site_url?: string;
  };
}

function extractFirstImageUrl(entry: MinifluxApiEntry): string | null {
  if (Array.isArray(entry.enclosures)) {
    for (const enc of entry.enclosures) {
      if (
        enc.url &&
        /^https?:\/\//i.test(enc.url) &&
        (!enc.mime_type || enc.mime_type.toLowerCase().startsWith("image/"))
      ) {
        return enc.url;
      }
    }
  }
  if (typeof entry.content === "string") {
    const match = entry.content.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

function stripHtmlSummary(html: string | undefined): string | null {
  if (!html) return null;
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.length > 360 ? `${text.slice(0, 357)}…` : text;
}

export async function syncMinifluxForUser(
  userId: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<{ fetched: number; cached: number; skipped: boolean }> {
  const config = await resolveMinifluxConfigForUser(userId);
  if (!config.apiKey) {
    throw new Error(
      "Miniflux API key is not configured. Set MINIFLUX_API_KEY or save an override in Settings."
    );
  }

  const safeBaseUrl = await validateMinifluxBaseUrl(config.baseUrl);
  const limit = Math.max(5, Math.min(80, options?.limit ?? MINIFLUX_DEFAULT_LIMIT));
  const endpoint = `${safeBaseUrl}/v1/entries?order=published_at&direction=desc&limit=${limit}`;

  const fetchImpl = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MINIFLUX_FETCH_TIMEOUT_MS);

  let payload: { entries?: MinifluxApiEntry[] };
  try {
    const res = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        "X-Auth-Token": config.apiKey,
        Accept: "application/json",
      },
      redirect: "manual",
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Miniflux API returned HTTP ${res.status}.`);
    }
    payload = (await res.json()) as { entries?: MinifluxApiEntry[] };
  } finally {
    clearTimeout(timeout);
  }

  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  let cached = 0;

  for (const entry of entries) {
    if (!entry || typeof entry.id !== "number") continue;
    const remoteThumbUrl = extractFirstImageUrl(entry);
    const thumb = remoteThumbUrl
      ? await mirrorDiscoveryThumbnailFromUrl(remoteThumbUrl)
      : null;

    const publishedDate = entry.published_at
      ? new Date(entry.published_at)
      : new Date();
    const validPublished = Number.isNaN(publishedDate.getTime())
      ? new Date()
      : publishedDate;

    await upsertDiscoveryItem({
      source: "miniflux_rss",
      externalId: `miniflux:${entry.id}`,
      type: thumb || remoteThumbUrl ? "Image" : "Link",
      title: entry.title?.trim() || null,
      descriptionMd: stripHtmlSummary(entry.content),
      sourceUrl:
        entry.url && /^https?:\/\//i.test(entry.url) ? entry.url : null,
      authorName: entry.feed?.title?.trim() || entry.author?.trim() || "Miniflux",
      authorSlug: null,
      remoteThumbUrl,
      thumbPath: thumb?.thumbPath ?? null,
      blurDataUrl: thumb?.blurDataUrl ?? null,
      thumbBytes: thumb?.thumbBytes ?? 0,
      connectionsCount: 0,
      publishedAt: validPublished,
      metadataJson: {
        minifluxEntryId: entry.id,
        feedTitle: entry.feed?.title ?? null,
        feedSiteUrl: entry.feed?.site_url ?? null,
      },
    });
    cached += 1;
  }

  await db
    .update(userPreferences)
    .set({ minifluxLastSyncedAt: new Date(), updatedAt: new Date() })
    .where(eq(userPreferences.userId, userId));

  return { fetched: entries.length, cached, skipped: false };
}

/**
 * Daily background sync ONLY for users who explicitly opted in to Miniflux RSS.
 * Never touches or crawls Are.na.
 */
export async function syncAllEnabledMinifluxUsers(): Promise<{
  usersChecked: number;
  usersSynced: number;
  itemsCached: number;
}> {
  const optedIn = await db
    .select({ userId: userPreferences.userId })
    .from(userPreferences)
    .where(eq(userPreferences.minifluxEnabled, true));

  let usersSynced = 0;
  let itemsCached = 0;

  for (const row of optedIn) {
    try {
      const config = await resolveMinifluxConfigForUser(row.userId);
      if (!config.configured) continue;
      const result = await syncMinifluxForUser(row.userId);
      usersSynced += 1;
      itemsCached += result.cached;
    } catch (err) {
      console.warn(
        `[discovery:miniflux] Sync failed for user ${row.userId}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return {
    usersChecked: optedIn.length,
    usersSynced,
    itemsCached,
  };
}
