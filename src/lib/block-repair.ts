import { and, asc, eq, gt, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { blocks } from "@/db/schema";
import {
  inferCanonicalBlockClassification,
  isPlaceholderBookmarkText,
} from "@/lib/block-media";
import { runBoundedQueue } from "@/lib/upload-queue";
import { scrapeUrl, type ScrapedUrlResult } from "@/lib/scraper";

/**
 * Current schema-level block media/snippet repair watermark stored inside
 * `blocks.arenaSnapshotJson.blockRepairVersion`. Increment only when a new
 * deterministic classification pass is introduced.
 */
export const BLOCK_REPAIR_VERSION = 2;

const DEFAULT_SCRAPE_BATCH_LIMIT = 12;
const DEFAULT_SCRAPE_CONCURRENCY = 3;
const REPAIR_PAGE_SIZE = 400;
const DEFAULT_MAX_SCAN_BLOCKS = 4_000;

export interface BlockRepairSummary {
  scanned: number;
  deterministicFixed: number;
  webEnriched: number;
  scrapeAttempted: number;
}

export interface RepairDatabaseBlocksOptions {
  /** Maximum number of Link/Media blocks to enrich over HTTP in a single pass. */
  maxWebEnrich?: number;
  /** Maximum total blocks to scan across paginated deterministic batches. */
  maxScan?: number;
  /** Skip network scraping and run only zero-cost deterministic repairs. */
  deterministicOnly?: boolean;
  /** Optional dependency injection for unit tests. */
  scrapeFn?: (url: string) => Promise<ScrapedUrlResult>;
}

let activeStartupRepairPromise: Promise<BlockRepairSummary> | null = null;

function readSnapshotRecord(
  raw: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  return raw && typeof raw === "object" ? { ...raw } : {};
}

/**
 * Automatically repairs existing PostgreSQL blocks that were stored with a
 * degraded type (e.g. Media/Link saved as Text), missing safe iframe embeds,
 * placeholder bookmark descriptions, or missing web snippets / thumbnails.
 *
 * - Stage 1 (zero external network): deterministically re-classifies type,
 *   recovers source URLs and allowlisted embeds from columns + stored snapshots,
 *   and strips placeholder bookmark text across paginated cursor batches.
 * - Stage 2 (bounded, SSRF-safe): enriches Link/Media blocks missing a web
 *   snippet or thumbnail via `scrapeUrl`, stamping `webEnrichAttemptedAt` so
 *   each block is attempted at most once.
 */
export async function repairDatabaseBlocks(
  options: RepairDatabaseBlocksOptions = {}
): Promise<BlockRepairSummary> {
  const maxWebEnrich = Math.max(
    0,
    options.maxWebEnrich ?? DEFAULT_SCRAPE_BATCH_LIMIT
  );
  const maxScan = Math.max(
    1,
    options.maxScan ?? DEFAULT_MAX_SCAN_BLOCKS
  );
  const scrapeFn = options.scrapeFn ?? ((url: string) => scrapeUrl(url));

  const baseFilter = or(
    inArray(blocks.type, ["Link", "Media", "Text"]),
    isNotNull(blocks.sourceUrl),
    sql`coalesce((${blocks.arenaSnapshotJson}->>'blockRepairVersion')::int, 0) < ${BLOCK_REPAIR_VERSION}`
  );

  let scanned = 0;
  let deterministicFixed = 0;
  let cursorId: string | null = null;
  const webEnrichQueue: Array<{
    row: typeof blocks.$inferSelect;
    sourceUrl: string;
    currentType: typeof blocks.$inferSelect.type;
    currentTitle: string | null;
    currentDescription: string | null;
    currentContent: string | null;
    currentEmbedHtml: string | null;
    snapshot: Record<string, unknown>;
  }> = [];

  while (scanned < maxScan) {
    const pageLimit = Math.min(REPAIR_PAGE_SIZE, maxScan - scanned);
    const whereClause: SQL | undefined = cursorId
      ? and(baseFilter, gt(blocks.id, cursorId))
      : baseFilter;

    const batch = await db
      .select()
      .from(blocks)
      .where(whereClause)
      .orderBy(asc(blocks.id))
      .limit(pageLimit);

    if (batch.length === 0) {
      break;
    }

    scanned += batch.length;
    cursorId = batch[batch.length - 1]!.id;

    for (const row of batch) {
      const snapshot = readSnapshotRecord(row.arenaSnapshotJson);
      const prevVersion =
        typeof snapshot.blockRepairVersion === "number"
          ? snapshot.blockRepairVersion
          : 0;
      const alreadyScraped = typeof snapshot.webEnrichAttemptedAt === "string";

      const classified = inferCanonicalBlockClassification({
        type: row.type,
        title: row.title,
        sourceUrl: row.sourceUrl,
        embedHtml: row.embedHtml,
        mimeType: row.mimeType,
        localFilePath: row.localFilePath,
        thumbFilePath: row.thumbFilePath,
        contentMd: row.contentMd,
        descriptionMd: row.descriptionMd,
        linkedChannelId: row.linkedChannelId,
        arenaSnapshotJson: snapshot,
      });

      const nextLocalFilePath =
        row.localFilePath || classified.recoveredLocalFilePath || null;
      const nextMimeType = row.mimeType || classified.recoveredMimeType || null;
      const isAnimatedGif =
        nextMimeType?.toLowerCase() === "image/gif" ||
        /\.gif(?:$|\?|#)/i.test(nextLocalFilePath ?? "");
      const nextThumbFilePath =
        isAnimatedGif &&
        row.thumbFilePath &&
        /\.webp(?:$|\?|#)/i.test(row.thumbFilePath)
          ? null
          : row.thumbFilePath || classified.recoveredThumbFilePath || null;

      const deterministicChanged =
        classified.type !== row.type ||
        classified.sourceUrl !== row.sourceUrl ||
        classified.embedHtml !== row.embedHtml ||
        classified.descriptionMd !== row.descriptionMd ||
        classified.contentMd !== row.contentMd ||
        nextLocalFilePath !== row.localFilePath ||
        nextThumbFilePath !== row.thumbFilePath ||
        nextMimeType !== row.mimeType;

      const shouldStampVersion = prevVersion < BLOCK_REPAIR_VERSION;

      if (deterministicChanged || shouldStampVersion) {
        const nextSnapshot: Record<string, unknown> = {
          ...snapshot,
          blockRepairVersion: BLOCK_REPAIR_VERSION,
        };
        await db
          .update(blocks)
          .set({
            type: classified.type,
            sourceUrl: classified.sourceUrl,
            embedHtml: classified.embedHtml,
            descriptionMd: classified.descriptionMd,
            contentMd: classified.contentMd,
            localFilePath: nextLocalFilePath,
            thumbFilePath: nextThumbFilePath,
            mimeType: nextMimeType,
            arenaSnapshotJson: nextSnapshot,
          })
          .where(eq(blocks.id, row.id));

        if (deterministicChanged) {
          deterministicFixed += 1;
        }
        snapshot.blockRepairVersion = BLOCK_REPAIR_VERSION;
      }

      if (
        !options.deterministicOnly &&
        !alreadyScraped &&
        classified.needsWebEnrichment &&
        classified.sourceUrl &&
        webEnrichQueue.length < maxWebEnrich
      ) {
        webEnrichQueue.push({
          row,
          sourceUrl: classified.sourceUrl,
          currentType: classified.type,
          currentTitle: row.title,
          currentDescription: classified.descriptionMd,
          currentContent: classified.contentMd,
          currentEmbedHtml: classified.embedHtml,
          snapshot,
        });
      }
    }

    if (batch.length < pageLimit) {
      break;
    }
  }

  let webEnriched = 0;
  let scrapeAttempted = 0;

  if (!options.deterministicOnly && webEnrichQueue.length > 0) {
    await runBoundedQueue(
      webEnrichQueue,
      DEFAULT_SCRAPE_CONCURRENCY,
      async (item) => {
        scrapeAttempted += 1;
        const attemptedAt = new Date().toISOString();
        try {
          const scraped = await scrapeFn(item.sourceUrl);
          const nextType =
            scraped.blockType === "Media" || Boolean(scraped.embedHtml)
              ? "Media"
              : scraped.blockType === "Image"
                ? "Image"
                : scraped.blockType === "Attachment"
                  ? "Attachment"
                  : item.currentType;
          const nextTitle = item.currentTitle?.trim()
            ? item.currentTitle
            : scraped.title;
          const nextDescription =
            item.currentDescription && !isPlaceholderBookmarkText(item.currentDescription)
              ? item.currentDescription
              : scraped.description;
          const nextContent = item.currentContent?.trim()
            ? item.currentContent
            : scraped.excerptMd;
          const nextEmbedHtml = item.currentEmbedHtml || scraped.embedHtml;
          const nextLocalFile = item.row.localFilePath || scraped.localFilePath;
          const nextThumbFile = item.row.thumbFilePath || scraped.thumbFilePath;
          const nextMime = item.row.mimeType || scraped.mimeType;
          const nextSize = item.row.fileSizeBytes ?? scraped.fileSizeBytes;
          const nextWidth = item.row.width ?? scraped.width;
          const nextHeight = item.row.height ?? scraped.height;

          await db
            .update(blocks)
            .set({
              type: nextType,
              title: nextTitle,
              descriptionMd: nextDescription,
              contentMd: nextContent,
              embedHtml: nextEmbedHtml,
              localFilePath: nextLocalFile,
              thumbFilePath: nextThumbFile,
              mimeType: nextMime,
              fileSizeBytes: nextSize,
              width: nextWidth,
              height: nextHeight,
              arenaSnapshotJson: {
                ...item.snapshot,
                blockRepairVersion: BLOCK_REPAIR_VERSION,
                webEnrichAttemptedAt: attemptedAt,
              },
            })
            .where(eq(blocks.id, item.row.id));

          webEnriched += 1;
        } catch {
          // Stamp attempt timestamp so unreachable / SSRF-blocked URLs are never retried in loops
          await db
            .update(blocks)
            .set({
              arenaSnapshotJson: {
                ...item.snapshot,
                blockRepairVersion: BLOCK_REPAIR_VERSION,
                webEnrichAttemptedAt: attemptedAt,
              },
            })
            .where(eq(blocks.id, item.row.id))
            .catch(() => undefined);
        }
      }
    );
  }

  return {
    scanned,
    deterministicFixed,
    webEnriched,
    scrapeAttempted,
  };
}

/**
 * Triggers a single non-blocking startup repair pass per server process.
 * Safe to invoke from API routes or sync flows without stalling responses.
 */
export function triggerBackgroundBlockRepairOnce(): void {
  if (activeStartupRepairPromise) return;
  activeStartupRepairPromise = repairDatabaseBlocks({
    maxWebEnrich: DEFAULT_SCRAPE_BATCH_LIMIT,
  }).catch(() => ({
    scanned: 0,
    deterministicFixed: 0,
    webEnriched: 0,
    scrapeAttempted: 0,
  }));
}
