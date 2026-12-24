import { desc, eq, inArray, ne, sql } from "drizzle-orm";
import { after, NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { blocks, discoveryItems, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  DEFAULT_USER_PREFERENCES,
  getOptionalSession,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { markDiscoveryItemsShown } from "@/lib/cache-budget";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoDiscoveryFeed } from "@/lib/demo-store";
import {
  generateDiscoverySeed,
  normalizeHalfLifeDays,
  paginateRankedCandidates,
  rankDiscoveryCandidates,
  type DiscoveryRankCandidate,
} from "@/lib/feed-ranker";
import type {
  BlockType,
  DiscoveryFeedItem,
  DiscoveryFeedResponse,
  DiscoveryItemSource,
  DiscoveryScope,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function scheduleAfterResponse(task: () => Promise<void>) {
  try {
    after(task);
  } catch {
    void task().catch(() => {});
  }
}

function safeHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

interface RawDiscoveryCandidate extends DiscoveryRankCandidate {
  source: DiscoveryItemSource;
  localBlockId: string | null;
  discoveryItemId: string | null;
  arenaBlockId: number | null;
  type: BlockType;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  authorName: string | null;
  authorSlug: string | null;
  thumbPath: string | null;
  blurDataUrl: string | null;
  remoteThumbUrl: string | null;
  localFilePath: string | null;
  originalImageUrl: string | null;
  attachmentUrl: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  embedHtml: string | null;
  fallbackMediaUrls: string[];
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const parsedSeed = Number.parseInt(searchParams.get("seed") ?? "", 10);
    const seed =
      Number.isFinite(parsedSeed) && parsedSeed > 0
        ? parsedSeed
        : generateDiscoverySeed();
    const parsedCursor = Number.parseInt(searchParams.get("cursor") ?? "0", 10);
    const cursor =
      Number.isFinite(parsedCursor) && parsedCursor >= 0 ? parsedCursor : 0;
    const parsedLimit = Number.parseInt(searchParams.get("limit") ?? "24", 10);
    const limit = Math.max(
      1,
      Math.min(48, Number.isFinite(parsedLimit) ? parsedLimit : 24)
    );

    const rawScope = searchParams.get("scope");
    const scope: DiscoveryScope =
      rawScope === "mine" || rawScope === "all" ? rawScope : "network";
    const rawSort = searchParams.get("sort");
    const sort: "ranked" | "recent" =
      rawSort === "recent" ? "recent" : "ranked";

    const rawAsOf = searchParams.get("asOf");
    const parsedAsOf = rawAsOf ? Number.parseInt(rawAsOf, 10) : Number.NaN;
    const nowEpoch = Date.now();
    // Clamp client-provided session snapshot to within +/- 24h of server time
    const asOfMs =
      Number.isFinite(parsedAsOf) &&
      Math.abs(nowEpoch - parsedAsOf) <= 24 * 60 * 60 * 1000
        ? parsedAsOf
        : null;
    const asOfDate = asOfMs !== null ? new Date(asOfMs) : undefined;

    if (isDemoModeEnabled()) {
      const demoResponse = await getDemoDiscoveryFeed({
        seed,
        cursor,
        limit,
        scope,
        sort,
        asOf: asOfMs,
      });
      return NextResponse.json(demoResponse);
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;
    const mySlugs = new Set(
      [
        session?.user.username?.trim().toLowerCase() ?? "",
        session?.arenaConnection?.arenaUsername?.trim().toLowerCase() ?? "",
      ].filter(Boolean)
    );

    const halfLifeDays = normalizeHalfLifeDays(
      session?.preferences.discoveryHalfLifeDays ??
        DEFAULT_USER_PREFERENCES.discoveryHalfLifeDays
    );
    const minifluxIncluded = Boolean(session?.preferences.minifluxEnabled);

    const allowedEphemeralSources: Array<
      "arena_view_cache" | "miniflux_rss" | "local_folder"
    > = minifluxIncluded
      ? ["arena_view_cache", "miniflux_rss", "local_folder"]
      : ["arena_view_cache", "local_folder"];

    const vaultConnCountSql = sql<number>`GREATEST(
      (SELECT count(*)::int FROM connections c2 WHERE c2.block_id = ${blocks.id} AND c2.channel_id IN (SELECT id FROM channels WHERE ${visibleChannelSql(viewerId)})),
      CASE WHEN jsonb_typeof(${blocks.arenaSnapshotJson}->'remoteConnections') = 'array' THEN jsonb_array_length(${blocks.arenaSnapshotJson}->'remoteConnections') ELSE 0 END
    )`;
    const vaultRemoteThumbSql = sql<string | null>`coalesce(
      ${blocks.arenaSnapshotJson}->'image'->'medium'->>'src',
      ${blocks.arenaSnapshotJson}->'image'->'large'->>'src',
      ${blocks.arenaSnapshotJson}->'image'->'display'->>'src',
      ${blocks.arenaSnapshotJson}->'image'->>'src',
      ${blocks.arenaSnapshotJson}->'image'->'square'->>'src',
      ${blocks.arenaSnapshotJson}->'image'->'small'->>'src',
      ${blocks.arenaSnapshotJson}->>'remoteThumbUrl'
    )`;
    const vaultAttachmentUrlSql = sql<string | null>`coalesce(
      ${blocks.arenaSnapshotJson}->'attachment'->>'url',
      ${blocks.arenaSnapshotJson}->>'attachmentUrl'
    )`;

    const vaultSelect = {
      id: blocks.id,
      authorId: blocks.authorId,
      type: blocks.type,
      title: blocks.title,
      descriptionMd: blocks.descriptionMd,
      contentMd: blocks.contentMd,
      sourceUrl: blocks.sourceUrl,
      thumbFilePath: blocks.thumbFilePath,
      blurDataUrl: blocks.blurDataUrl,
      localFilePath: blocks.localFilePath,
      mimeType: blocks.mimeType,
      width: blocks.width,
      height: blocks.height,
      embedHtml: blocks.embedHtml,
      remoteThumbUrl: vaultRemoteThumbSql,
      attachmentUrl: vaultAttachmentUrlSql,
      connectionsCount: vaultConnCountSql,
      arenaBlockId: blocks.arenaBlockId,
      createdAt: blocks.createdAt,
      discoveryLastShownAt: blocks.discoveryLastShownAt,
      discoverySeenCount: blocks.discoverySeenCount,
      authorUsername: users.username,
      authorFullName: users.fullName,
    };
    const vaultWhere = sql`${visibleBlockSql(viewerId)} AND ${ne(blocks.type, "Channel")}`;

    // Fetch visible permanent vault blocks and ephemeral discovery_items in parallel.
    // In ranked mode, combine newest + highest-connection pools so older high-signal items can rank onto page 1.
    const [
      recentVaultRows,
      connectedVaultRows,
      recentEphemeralRows,
      connectedEphemeralRows,
    ] = await Promise.all([
      db
        .select(vaultSelect)
        .from(blocks)
        .innerJoin(users, eq(blocks.authorId, users.id))
        .where(vaultWhere)
        .orderBy(desc(blocks.createdAt))
        .limit(sort === "ranked" ? 500 : 350),
      sort === "ranked"
        ? db
            .select(vaultSelect)
            .from(blocks)
            .innerJoin(users, eq(blocks.authorId, users.id))
            .where(vaultWhere)
            .orderBy(desc(vaultConnCountSql), desc(blocks.createdAt))
            .limit(250)
        : Promise.resolve([]),
      scope === "mine"
        ? Promise.resolve([])
        : db
            .select()
            .from(discoveryItems)
            .where(inArray(discoveryItems.source, allowedEphemeralSources))
            .orderBy(desc(discoveryItems.publishedAt))
            .limit(sort === "ranked" ? 500 : 350),
      scope === "mine" || sort !== "ranked"
        ? Promise.resolve([])
        : db
            .select()
            .from(discoveryItems)
            .where(inArray(discoveryItems.source, allowedEphemeralSources))
            .orderBy(
              desc(discoveryItems.connectionsCount),
              desc(discoveryItems.publishedAt)
            )
            .limit(250),
    ]);

    const seenVaultIds = new Set<string>();
    const vaultRows: typeof recentVaultRows = [];
    for (const row of [...recentVaultRows, ...connectedVaultRows]) {
      if (seenVaultIds.has(row.id)) continue;
      seenVaultIds.add(row.id);
      vaultRows.push(row);
    }

    const seenEphemeralIds = new Set<string>();
    const ephemeralRows: Array<typeof discoveryItems.$inferSelect> = [];
    for (const row of [...recentEphemeralRows, ...connectedEphemeralRows]) {
      if (seenEphemeralIds.has(row.id)) continue;
      seenEphemeralIds.add(row.id);
      ephemeralRows.push(row);
    }

    const savedArenaBlockIds = new Set<number>();
    const candidates: RawDiscoveryCandidate[] = [];

    for (const row of vaultRows) {
      if (typeof row.arenaBlockId === "number") {
        savedArenaBlockIds.add(row.arenaBlockId);
      }
      const isMine = viewerId !== null && row.authorId === viewerId;
      if (scope === "network" && isMine) continue;
      if (scope === "mine" && !isMine) continue;

      const remoteThumbUrl = safeHttpUrl(row.remoteThumbUrl);
      const attachmentUrl = safeHttpUrl(row.attachmentUrl);
      const fallbackMediaUrls = remoteThumbUrl ? [remoteThumbUrl] : [];
      const isAnimatedGif =
        (row.mimeType ?? "").toLowerCase() === "image/gif" ||
        /\.gif(?:\?|$|#)/i.test(row.localFilePath ?? "");

      candidates.push({
        id: `vault:${row.id}`,
        source: "local_vault",
        localBlockId: row.id,
        discoveryItemId: null,
        arenaBlockId: row.arenaBlockId ?? null,
        type: row.type,
        title: row.title,
        descriptionMd: row.descriptionMd,
        contentMd: row.contentMd,
        sourceUrl: row.sourceUrl,
        authorName: row.authorFullName || row.authorUsername,
        authorSlug: row.authorUsername,
        thumbPath: isAnimatedGif
          ? row.localFilePath || row.thumbFilePath
          : row.thumbFilePath || row.localFilePath,
        blurDataUrl: row.blurDataUrl ?? null,
        remoteThumbUrl,
        localFilePath: row.localFilePath,
        originalImageUrl: remoteThumbUrl,
        attachmentUrl,
        mimeType: row.mimeType,
        width: row.width ?? null,
        height: row.height ?? null,
        embedHtml: row.embedHtml,
        fallbackMediaUrls,
        connectionsCount: Number(row.connectionsCount ?? 0),
        publishedAt: row.createdAt,
        lastShownAt: row.discoveryLastShownAt ?? null,
        seenCount: row.discoverySeenCount ?? 0,
      });
    }

    for (const row of ephemeralRows) {
      // Deduplicate against blocks already permanently saved in the user's vault
      if (
        typeof row.arenaBlockId === "number" &&
        savedArenaBlockIds.has(row.arenaBlockId)
      ) {
        continue;
      }
      if (
        scope === "network" &&
        row.authorSlug &&
        mySlugs.has(row.authorSlug.trim().toLowerCase())
      ) {
        continue;
      }

      const meta =
        row.metadataJson && typeof row.metadataJson === "object"
          ? (row.metadataJson as Record<string, unknown>)
          : null;
      const cachedAssetPath =
        typeof meta?.cachedAssetPath === "string" ? meta.cachedAssetPath : null;
      const originalImageUrl =
        typeof meta?.originalImageUrl === "string"
          ? meta.originalImageUrl
          : row.remoteThumbUrl;
      const attachmentUrl =
        typeof meta?.attachmentUrl === "string" ? meta.attachmentUrl : null;
      const mimeType =
        (typeof meta?.cachedAssetMimeType === "string" && meta.cachedAssetMimeType) ||
        (typeof meta?.attachmentContentType === "string" && meta.attachmentContentType) ||
        (typeof meta?.imageContentType === "string" && meta.imageContentType) ||
        null;
      const embedHtml =
        typeof meta?.embedHtml === "string" ? meta.embedHtml : null;
      const metaFallbacks = Array.isArray(meta?.fallbackMediaUrls)
        ? meta.fallbackMediaUrls.filter(
            (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)
          )
        : [];
      const fallbackMediaUrls = Array.from(
        new Set(
          [
            ...metaFallbacks,
            originalImageUrl,
            row.remoteThumbUrl,
          ].filter(
            (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)
          )
        )
      );

      candidates.push({
        id: `ephemeral:${row.id}`,
        source: row.source,
        localBlockId: null,
        discoveryItemId: row.id,
        arenaBlockId: row.arenaBlockId ?? null,
        type: row.type,
        title: row.title,
        descriptionMd: row.descriptionMd,
        contentMd: row.contentMd,
        sourceUrl: row.sourceUrl,
        authorName: row.authorName,
        authorSlug: row.authorSlug,
        thumbPath: row.thumbPath,
        blurDataUrl: row.blurDataUrl ?? null,
        remoteThumbUrl: row.remoteThumbUrl,
        localFilePath: cachedAssetPath || attachmentUrl || row.thumbPath || originalImageUrl || null,
        originalImageUrl,
        attachmentUrl,
        mimeType,
        width: null,
        height: null,
        embedHtml,
        fallbackMediaUrls,
        connectionsCount: row.connectionsCount ?? 0,
        publishedAt: row.publishedAt,
        lastShownAt: row.lastShownAt ?? null,
        seenCount: row.seenCount ?? 0,
      });
    }

    const ranked = rankDiscoveryCandidates(candidates, {
      seed,
      halfLifeDays,
      now: asOfDate,
      sessionStartedAt: asOfDate ?? null,
      sort,
    });
    const page = paginateRankedCandidates(ranked, cursor, limit);

    const items: DiscoveryFeedItem[] = page.items.map((entry) => ({
      id: entry.item.id,
      source: entry.item.source,
      localBlockId: entry.item.localBlockId,
      discoveryItemId: entry.item.discoveryItemId,
      arenaBlockId: entry.item.arenaBlockId,
      type: entry.item.type,
      title: entry.item.title,
      descriptionMd: entry.item.descriptionMd,
      contentMd: entry.item.contentMd,
      sourceUrl: entry.item.sourceUrl,
      authorName: entry.item.authorName,
      authorSlug: entry.item.authorSlug,
      thumbPath: entry.item.thumbPath,
      blurDataUrl: entry.item.blurDataUrl,
      remoteThumbUrl: entry.item.remoteThumbUrl,
      localFilePath: entry.item.localFilePath,
      originalImageUrl: entry.item.originalImageUrl,
      attachmentUrl: entry.item.attachmentUrl,
      mimeType: entry.item.mimeType,
      width: entry.item.width,
      height: entry.item.height,
      embedHtml: entry.item.embedHtml,
      fallbackMediaUrls: entry.item.fallbackMediaUrls,
      connectionsCount: entry.item.connectionsCount,
      publishedAt:
        entry.item.publishedAt instanceof Date
          ? entry.item.publishedAt.toISOString()
          : String(entry.item.publishedAt),
      lastShownAt:
        entry.item.lastShownAt instanceof Date
          ? entry.item.lastShownAt.toISOString()
          : entry.item.lastShownAt
            ? String(entry.item.lastShownAt)
            : null,
      seenCount: entry.item.seenCount,
      score: Math.round(entry.score * 10000) / 10000,
    }));

    // Best-effort post-response impression recording for novelty cooldown without stalling TTFB
    const shownVaultIds = items
      .map((i) => i.localBlockId)
      .filter((id): id is string => Boolean(id));
    const shownDiscoveryIds = items
      .map((i) => i.discoveryItemId)
      .filter((id): id is string => Boolean(id));

    if (shownVaultIds.length > 0 || shownDiscoveryIds.length > 0) {
      scheduleAfterResponse(async () => {
        await Promise.allSettled([
          shownVaultIds.length > 0
            ? db
                .update(blocks)
                .set({
                  discoveryLastShownAt: new Date(),
                  discoverySeenCount: sql`${blocks.discoverySeenCount} + 1`,
                })
                .where(inArray(blocks.id, shownVaultIds))
            : Promise.resolve(),
          shownDiscoveryIds.length > 0
            ? markDiscoveryItemsShown(shownDiscoveryIds)
            : Promise.resolve(),
        ]);
      });
    }

    const sourceCounts = {
      localVault: 0,
      arenaCache: 0,
      minifluxRss: 0,
      localFolder: 0,
    };
    for (const candidate of candidates) {
      if (candidate.source === "local_vault") sourceCounts.localVault += 1;
      else if (candidate.source === "arena_view_cache") sourceCounts.arenaCache += 1;
      else if (candidate.source === "miniflux_rss") sourceCounts.minifluxRss += 1;
      else if (candidate.source === "local_folder") sourceCounts.localFolder += 1;
    }

    const response: DiscoveryFeedResponse = {
      seed,
      cursor: page.cursor,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
      totalPoolCount: page.totalPoolCount,
      halfLifeDays,
      minifluxIncluded,
      scope,
      sourceCounts,
      items,
    };

    return NextResponse.json(response);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
