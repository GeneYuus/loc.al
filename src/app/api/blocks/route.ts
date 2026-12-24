import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
  parseJsonBody,
} from "@/lib/api-helpers";
import { evaluateArenaPushEligibility } from "@/lib/arena-sync-policy";
import {
  canConnectToChannel,
  canViewChannel,
  getOptionalSession,
  requireWriteActor,
  resolveApiKeyActor,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { getChannelCollaboratorAccess } from "@/lib/channel-collaborators";
import {
  applyCorsHeaders,
  authorizeLocalApiRequest,
  localApiOptionsResponse,
  unauthorizedLocalApiResponse,
} from "@/lib/local-api-auth";
import {
  DEMO_MAX_UPLOAD_BYTES,
  isDemoModeEnabled,
} from "@/lib/demo-mode";
import {
  createDemoBlock,
  getDemoChannelDetail,
  listDemoBlocks,
} from "@/lib/demo-store";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { detectCanonicalMediaFromUrl } from "@/lib/block-media";
import { triggerBackgroundBlockRepairOnce } from "@/lib/block-repair";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import { SsrfBlockedError, scrapeUrl } from "@/lib/scraper";
import { BLOCK_SUMMARY_COLUMNS } from "@/lib/serializers";
import { MAX_UPLOAD_BYTES, storeMediaBuffer } from "@/lib/storage";
import { writeThroughCreateBlockToArena } from "@/lib/sync-engine";
import type {
  BlockListSortMode,
  BlockSummary,
  BlockType,
  ConnectionWithBlock,
  LinkedChannelSummary,
} from "@/lib/types";

function parseBlockListSort(raw: string | null): BlockListSortMode {
  if (
    raw === "newest" ||
    raw === "oldest" ||
    raw === "updated" ||
    raw === "alpha" ||
    raw === "connections"
  ) {
    return raw;
  }
  return "newest";
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: NextRequest) {
  return localApiOptionsResponse(request);
}

const createJsonBlockSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    title: z.string().trim().max(240).optional().nullable(),
    contentMd: z.string().trim().min(1, "Markdown text content is required").max(100_000),
    descriptionMd: z.string().max(10_000).optional().nullable(),
    channelId: z.string().uuid().optional().nullable(),
  }),
  z.object({
    kind: z.literal("url"),
    url: z.string().trim().url("Please enter a valid http(s) URL."),
    title: z.string().trim().max(240).optional().nullable(),
    descriptionMd: z.string().max(10_000).optional().nullable(),
    channelId: z.string().uuid().optional().nullable(),
  }),
  z.object({
    kind: z.literal("channel"),
    linkedChannelId: z.string().uuid("Select a valid channel to link."),
    title: z.string().trim().max(240).optional().nullable(),
    descriptionMd: z.string().max(10_000).optional().nullable(),
    channelId: z.string().uuid().optional().nullable(),
  }),
]);

async function computeNextTopPosition(channelId: string): Promise<number> {
  const [row] = await db
    .select({
      minPos: sql<number | null>`min(${connections.position})`,
    })
    .from(connections)
    .where(eq(connections.channelId, channelId));

  if (row?.minPos === null || row?.minPos === undefined) {
    return 1000;
  }
  return Number(row.minPos) - 1000;
}

export async function GET(request: NextRequest) {
  const auth = authorizeLocalApiRequest(request);
  if (!auth.authorized) {
    return unauthorizedLocalApiResponse(auth);
  }
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim() ?? "";
    const typeFilter = searchParams.get("type");
    const sort = parseBlockListSort(searchParams.get("sort"));
    const limit = Math.min(
      Math.max(Number(searchParams.get("limit") ?? 48) || 48, 1),
      100
    );
    const offset = Math.max(Number(searchParams.get("offset") ?? 0) || 0, 0);

    if (isDemoModeEnabled()) {
      const validType =
        typeFilter === "Image" ||
        typeFilter === "Text" ||
        typeFilter === "Link" ||
        typeFilter === "Attachment" ||
        typeFilter === "Media" ||
        typeFilter === "Channel"
          ? typeFilter
          : undefined;
      const demo = await listDemoBlocks({
        limit,
        offset,
        type: validType,
        q: q || undefined,
        sort,
      });
      return applyCorsHeaders(
        NextResponse.json({
          blocks: demo.blocks,
          total: demo.total,
        }),
        auth.corsHeaders
      );
    }

    await ensureDbAndOwner();
    triggerBackgroundBlockRepairOnce();
    const session = await getOptionalSession(request);
    const hasValidApiKey = Boolean(request.headers.get("x-local-api-key"));
    const viewerId = session
      ? session.user.id
      : hasValidApiKey
        ? (await resolveApiKeyActor()).id
        : null;

    const searchClause = q
      ? or(
          sql`${blocks.searchTsv} @@ websearch_to_tsquery('english', ${q})`,
          ilike(blocks.title, `%${q}%`),
          ilike(blocks.descriptionMd, `%${q}%`),
          ilike(blocks.contentMd, `%${q}%`),
          ilike(blocks.sourceUrl, `%${q}%`)
        )
      : undefined;

    const conditions = [visibleBlockSql(viewerId)];

    if (
      typeFilter === "Image" ||
      typeFilter === "Text" ||
      typeFilter === "Link" ||
      typeFilter === "Attachment" ||
      typeFilter === "Media" ||
      typeFilter === "Channel"
    ) {
      conditions.push(eq(blocks.type, typeFilter));
    }

    if (searchClause) {
      conditions.push(searchClause);
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const blockConnCountSql = sql<number>`(SELECT count(*)::int FROM connections c2 WHERE c2.block_id = ${blocks.id})`;
    const orderByCols =
      sort === "oldest"
        ? [asc(blocks.createdAt), asc(blocks.id)]
        : sort === "updated"
          ? [desc(blocks.updatedAt), desc(blocks.createdAt), asc(blocks.id)]
          : sort === "alpha"
            ? [
                asc(
                  sql`lower(coalesce(${blocks.title}, ${blocks.sourceUrl}, ''))`
                ),
                desc(blocks.createdAt),
                asc(blocks.id),
              ]
            : sort === "connections"
              ? [desc(blockConnCountSql), desc(blocks.createdAt), asc(blocks.id)]
              : [desc(blocks.createdAt), asc(blocks.id)];

    const [rows, countRows] = await Promise.all([
      db
        .select({
          block: BLOCK_SUMMARY_COLUMNS,
          authorUsername: users.username,
          authorFullName: users.fullName,
        })
        .from(blocks)
        .innerJoin(users, eq(blocks.authorId, users.id))
        .where(whereClause)
        .orderBy(...orderByCols)
        .limit(limit)
        .offset(offset),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(blocks)
        .where(whereClause),
    ]);
    const total = Number(countRows[0]?.total ?? 0);

    const blockIds = rows.map((r) => r.block.id);
    const linkedChannelIds = Array.from(
      new Set(
        rows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );

    const [connCountRows, commentCountRows, linkedRows, linkedCountRows] =
      await Promise.all([
        blockIds.length > 0
          ? db
              .select({
                blockId: connections.blockId,
                count: sql<number>`count(*)::int`,
              })
              .from(connections)
              .where(inArray(connections.blockId, blockIds))
              .groupBy(connections.blockId)
          : Promise.resolve([]),
        blockIds.length > 0
          ? db
              .select({
                blockId: comments.blockId,
                count: sql<number>`count(*)::int`,
              })
              .from(comments)
              .where(inArray(comments.blockId, blockIds))
              .groupBy(comments.blockId)
          : Promise.resolve([]),
        linkedChannelIds.length > 0
          ? db
              .select({
                id: channels.id,
                slug: channels.slug,
                title: channels.title,
                visibility: channels.visibility,
                ownerUsername: users.username,
              })
              .from(channels)
              .innerJoin(users, eq(channels.ownerId, users.id))
              .where(
                and(
                  inArray(channels.id, linkedChannelIds),
                  visibleChannelSql(viewerId)
                )
              )
          : Promise.resolve([]),
        linkedChannelIds.length > 0
          ? db
              .select({
                channelId: connections.channelId,
                count: sql<number>`count(*)::int`,
              })
              .from(connections)
              .where(inArray(connections.channelId, linkedChannelIds))
              .groupBy(connections.channelId)
          : Promise.resolve([]),
      ]);

    const connCountMap = new Map<string, number>();
    for (const r of connCountRows) {
      connCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const commentCountMap = new Map<string, number>();
    for (const r of commentCountRows) {
      commentCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const linkedCountMap = new Map<string, number>();
    for (const r of linkedCountRows) {
      linkedCountMap.set(r.channelId, Number(r.count ?? 0));
    }

    const linkedMap = new Map<string, LinkedChannelSummary>();
    for (const lr of linkedRows) {
      linkedMap.set(lr.id, {
        id: lr.id,
        slug: lr.slug,
        title: lr.title,
        visibility: lr.visibility,
        ownerUsername: lr.ownerUsername,
        blockCount: linkedCountMap.get(lr.id) ?? 0,
      });
    }

    const result: BlockSummary[] = rows.map((row) => ({
      id: row.block.id,
      authorId: row.block.authorId,
      authorUsername: row.authorUsername,
      authorFullName: row.authorFullName,
      type: row.block.type,
      origin: row.block.origin,
      title: row.block.title,
      descriptionMd: row.block.descriptionMd,
      contentMd: row.block.contentMd,
      sourceUrl: row.block.sourceUrl,
      embedHtml: row.block.embedHtml,
      altText: row.block.altText,
      localFilePath: row.block.localFilePath,
      thumbFilePath: row.block.thumbFilePath,
      blurDataUrl: row.block.blurDataUrl,
      mimeType: row.block.mimeType,
      fileSizeBytes: row.block.fileSizeBytes,
      width: row.block.width,
      height: row.block.height,
      linkedChannelId: row.block.linkedChannelId,
      linkedChannel: row.block.linkedChannelId
        ? (linkedMap.get(row.block.linkedChannelId) ?? null)
        : null,
      arenaBlockId: row.block.arenaBlockId,
      arenaSourceUrl: row.block.arenaSourceUrl,
      syncState: row.block.syncState,
      localVerifiedSha256: row.block.localVerifiedSha256,
      onlinePrunedAt: row.block.onlinePrunedAt
        ? row.block.onlinePrunedAt.toISOString()
        : null,
      protectFromPrune: row.block.protectFromPrune,
      createdAt: row.block.createdAt.toISOString(),
      updatedAt: row.block.updatedAt.toISOString(),
      connectionCount: connCountMap.get(row.block.id) ?? 0,
      commentCount: commentCountMap.get(row.block.id) ?? 0,
    }));

    return applyCorsHeaders(
      NextResponse.json({ blocks: result, total }),
      auth.corsHeaders
    );
  } catch (error) {
    return applyCorsHeaders(apiErrorResponse(error), auth.corsHeaders);
  }
}

export async function POST(request: NextRequest) {
  let corsHeaders: Record<string, string> = {};
  try {
    if (isDemoModeEnabled()) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("multipart/form-data")) {
        const formData = await request.formData();
        const fileEntry = formData.get("file");
        if (!(fileEntry instanceof File)) {
          return NextResponse.json(
            { error: "Missing uploaded file field." },
            { status: 400 }
          );
        }
        if (fileEntry.size === 0) {
          return NextResponse.json(
            { error: "Cannot upload an empty file." },
            { status: 400 }
          );
        }
        if (fileEntry.size > DEMO_MAX_UPLOAD_BYTES) {
          return NextResponse.json(
            {
              error: `Preview demo mode caps uploads at ${Math.round(
                DEMO_MAX_UPLOAD_BYTES / (1024 * 1024)
              )} MB to keep the preview container stable.`,
            },
            { status: 413 }
          );
        }
        const rawChannelId = formData.get("channelId");
        const channelId =
          typeof rawChannelId === "string" && rawChannelId.trim()
            ? rawChannelId.trim()
            : null;
        if (channelId && !isValidUuid(channelId)) {
          return NextResponse.json(
            { error: "Invalid channelId format." },
            { status: 400 }
          );
        }
        const titleField = formData.get("title");
        const descField = formData.get("descriptionMd");
        const altField = formData.get("altText");
        const buffer = Buffer.from(await fileEntry.arrayBuffer());
        let stored;
        try {
          stored = await storeMediaBuffer(buffer, {
            originalFilename: fileEntry.name,
          });
        } catch (err) {
          return NextResponse.json(
            {
              error:
                err instanceof Error
                  ? err.message
                  : "Uploaded file was rejected by magic-byte validation.",
            },
            { status: 400 }
          );
        }
        const blockType: BlockType =
          stored.mimeType.startsWith("image/") &&
          stored.mimeType !== "image/vnd.adobe.photoshop"
            ? "Image"
            : "Attachment";
        const title =
          typeof titleField === "string" && titleField.trim()
            ? titleField.trim()
            : fileEntry.name || `${blockType} block`;
        const created = await createDemoBlock({
          type: blockType,
          title,
          descriptionMd:
            typeof descField === "string" && descField.trim()
              ? descField.trim()
              : null,
          altText:
            typeof altField === "string" && altField.trim()
              ? altField.trim()
              : null,
          localFilePath: stored.localFilePath,
          thumbFilePath: stored.thumbFilePath,
          blurDataUrl: stored.blurDataUrl,
          mimeType: stored.mimeType,
          fileSizeBytes: stored.fileSizeBytes,
          width: stored.width,
          height: stored.height,
          channelId,
        });
        return NextResponse.json(
          created.connection
            ? { block: created.block, connection: created.connection }
            : { block: created.block },
          { status: 201 }
        );
      }

      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) return bodyResult.response;
      const parsed = createJsonBlockSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid block payload." },
          { status: 400 }
        );
      }
      const data = parsed.data;

      if (data.kind === "text") {
        const created = await createDemoBlock({
          type: "Text",
          title: data.title?.trim() || null,
          contentMd: data.contentMd,
          descriptionMd: data.descriptionMd?.trim() || null,
          channelId: data.channelId ?? null,
        });
        return NextResponse.json(
          created.connection
            ? { block: created.block, connection: created.connection }
            : { block: created.block },
          { status: 201 }
        );
      }

      if (data.kind === "url") {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(data.url);
          if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
            throw new Error("Only http:// and https:// URLs are permitted.");
          }
        } catch (err) {
          return NextResponse.json(
            {
              error:
                err instanceof Error ? err.message : "Invalid URL provided.",
            },
            { status: 400 }
          );
        }

        let scraped = null;
        try {
          scraped = await scrapeUrl(parsedUrl.href);
        } catch (err) {
          if (err instanceof SsrfBlockedError) {
            return NextResponse.json({ error: err.message }, { status: 400 });
          }
          // Fall back cleanly if the preview environment cannot reach the target host
        }

        const canonicalHint = detectCanonicalMediaFromUrl(
          parsedUrl.href,
          data.title?.trim() || scraped?.title || null
        );
        const resolvedType: BlockType =
          scraped?.blockType === "Image"
            ? "Image"
            : scraped?.blockType === "Attachment"
              ? "Attachment"
              : scraped?.blockType === "Media" ||
                  Boolean(scraped?.embedHtml) ||
                  canonicalHint?.kind === "embed"
                ? "Media"
                : canonicalHint?.kind === "image"
                  ? "Image"
                  : canonicalHint?.kind === "video" ||
                      canonicalHint?.kind === "audio" ||
                      canonicalHint?.kind === "pdf"
                    ? "Attachment"
                    : "Link";

        const created = await createDemoBlock({
          type: resolvedType,
          title:
            data.title?.trim() ||
            scraped?.title ||
            parsedUrl.hostname.replace(/^www\./, ""),
          descriptionMd:
            data.descriptionMd?.trim() || scraped?.description || null,
          contentMd: scraped?.excerptMd ?? null,
          sourceUrl: scraped?.finalUrl ?? parsedUrl.href,
          embedHtml: scraped?.embedHtml ?? canonicalHint?.embedHtml ?? null,
          localFilePath:
            scraped?.localFilePath ??
            (resolvedType === "Image" || resolvedType === "Attachment"
              ? parsedUrl.href
              : null),
          thumbFilePath: scraped?.thumbFilePath ?? null,
          blurDataUrl: scraped?.blurDataUrl ?? null,
          mimeType: scraped?.mimeType ?? null,
          fileSizeBytes: scraped?.fileSizeBytes ?? null,
          width: scraped?.width ?? null,
          height: scraped?.height ?? null,
          channelId: data.channelId ?? null,
        });
        return NextResponse.json(
          created.connection
            ? { block: created.block, connection: created.connection }
            : { block: created.block },
          { status: 201 }
        );
      }

      if (data.channelId && data.channelId === data.linkedChannelId) {
        return NextResponse.json(
          { error: "A channel cannot be nested inside itself." },
          { status: 400 }
        );
      }
      const linked = await getDemoChannelDetail(data.linkedChannelId);
      if (!linked) {
        return NextResponse.json(
          { error: "Referenced channel does not exist." },
          { status: 404 }
        );
      }
      const created = await createDemoBlock({
        type: "Channel",
        title: data.title?.trim() || linked.title,
        descriptionMd: data.descriptionMd?.trim() || null,
        linkedChannelId: linked.id,
        channelId: data.channelId ?? null,
      });
      return NextResponse.json(
        created.connection
          ? { block: created.block, connection: created.connection }
          : { block: created.block },
        { status: 201 }
      );
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }
    const owner = writeAuth.actor;
    corsHeaders = writeAuth.corsHeaders;
    const auth = { corsHeaders };

    const contentType = request.headers.get("content-type") ?? "";

    let createdBlock: typeof blocks.$inferSelect;
    let targetChannelId: string | null = null;
    const targetChannelSyncRef: {
      current: {
        id: string;
        ownerId: string;
        title: string;
        bridgeSyncMode: "none" | "pull_mirror" | "bidirectional";
        arenaChannelId: number | null;
        canAddBlocks: boolean;
      } | null;
    } = { current: null };
    let linkedChannel: LinkedChannelSummary | null = null;
    let linkedArenaChannelId: number | null = null;
    let uploadedMediaPaths: {
      localFilePath: string;
      thumbFilePath: string | null;
    } | null = null;

    const validateTargetChannel = async (channelId: string) => {
      const [targetCh] = await db
        .select({
          id: channels.id,
          ownerId: channels.ownerId,
          title: channels.title,
          visibility: channels.visibility,
          bridgeSyncMode: channels.bridgeSyncMode,
          arenaChannelId: channels.arenaChannelId,
        })
        .from(channels)
        .where(eq(channels.id, channelId))
        .limit(1);

      const collabAccess =
        targetCh && targetCh.ownerId !== owner.id
          ? await getChannelCollaboratorAccess(targetCh.id, owner.id)
          : { isCollaborator: false, canAddBlocks: false };
      const targetWithCollab = targetCh
        ? {
            ...targetCh,
            isCollaborator: collabAccess.isCollaborator,
            canAddBlocks: collabAccess.canAddBlocks,
          }
        : null;

      if (!targetWithCollab || !canViewChannel(targetWithCollab, owner.id)) {
        return applyCorsHeaders(
          NextResponse.json(
            { error: "Target channel not found." },
            { status: 404 }
          ),
          corsHeaders
        );
      }

      if (!canConnectToChannel(targetWithCollab, owner)) {
        return applyCorsHeaders(
          NextResponse.json(
            { error: "You do not have permission to add blocks to this channel." },
            { status: 403 }
          ),
          corsHeaders
        );
      }
      targetChannelSyncRef.current = {
        id: targetCh.id,
        ownerId: targetCh.ownerId,
        title: targetCh.title,
        bridgeSyncMode: targetCh.bridgeSyncMode,
        arenaChannelId: targetCh.arenaChannelId,
        canAddBlocks: targetCh.ownerId === owner.id || collabAccess.canAddBlocks,
      };
      return null;
    };

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const fileEntry = formData.get("file");

      if (!(fileEntry instanceof File)) {
        return applyCorsHeaders(
          NextResponse.json(
            { error: "Missing uploaded file field." },
            { status: 400 }
          ),
          auth.corsHeaders
        );
      }

      if (fileEntry.size === 0) {
        return applyCorsHeaders(
          NextResponse.json(
            { error: "Cannot upload an empty file." },
            { status: 400 }
          ),
          auth.corsHeaders
        );
      }

      if (fileEntry.size > MAX_UPLOAD_BYTES) {
        const maxMb = Math.max(1, Math.round(MAX_UPLOAD_BYTES / (1024 * 1024)));
        return applyCorsHeaders(
          NextResponse.json(
            { error: `File exceeds the ${maxMb} MB upload limit.` },
            { status: 413 }
          ),
          auth.corsHeaders
        );
      }

      const rawChannelId = formData.get("channelId");
      if (typeof rawChannelId === "string" && rawChannelId.trim()) {
        if (!isValidUuid(rawChannelId.trim())) {
          return applyCorsHeaders(
            NextResponse.json(
              { error: "Invalid channelId format." },
              { status: 400 }
            ),
            auth.corsHeaders
          );
        }
        targetChannelId = rawChannelId.trim();
        const chErr = await validateTargetChannel(targetChannelId);
        if (chErr) return chErr;
      }

      const titleField = formData.get("title");
      const descField = formData.get("descriptionMd");
      const altField = formData.get("altText");

      const buffer = Buffer.from(await fileEntry.arrayBuffer());
      let stored;
      try {
        stored = await storeMediaBuffer(buffer, {
          originalFilename: fileEntry.name,
        });
      } catch (err) {
        return applyCorsHeaders(
          NextResponse.json(
            {
              error:
                err instanceof Error
                  ? err.message
                  : "Uploaded file was rejected by magic-byte validation.",
            },
            { status: 400 }
          ),
          auth.corsHeaders
        );
      }

      const blockType: BlockType =
        stored.mimeType.startsWith("image/") &&
        stored.mimeType !== "image/vnd.adobe.photoshop"
          ? "Image"
          : "Attachment";

      const pushEligibility = evaluateArenaPushEligibility({
        blockType,
        fileSizeBytes: stored.fileSizeBytes,
        mimeType: stored.mimeType,
        localFilePath: stored.localFilePath,
      });

      const localMediaMeta: Record<string, unknown> = {};
      if (stored.imageSpecs) {
        localMediaMeta.imageSpecs = stored.imageSpecs;
      }
      if (!pushEligibility.eligible && pushEligibility.reason) {
        localMediaMeta.localOnlyReason = pushEligibility.reason;
      }

      const title =
        typeof titleField === "string" && titleField.trim()
          ? titleField.trim()
          : fileEntry.name || `${blockType} block`;

      const [inserted] = await db
        .insert(blocks)
        .values({
          authorId: owner.id,
          type: blockType,
          origin: "local",
          title,
          descriptionMd:
            typeof descField === "string" && descField.trim()
              ? descField.trim()
              : null,
          altText:
            typeof altField === "string" && altField.trim()
              ? altField.trim()
              : null,
          localFilePath: stored.localFilePath,
          thumbFilePath: stored.thumbFilePath,
          blurDataUrl: stored.blurDataUrl,
          mimeType: stored.mimeType,
          fileSizeBytes: stored.fileSizeBytes,
          width: stored.width,
          height: stored.height,
          localVerifiedSha256: stored.sha256,
          arenaSnapshotJson:
            Object.keys(localMediaMeta).length > 0
              ? { localMediaMeta }
              : null,
        })
        .returning();

      createdBlock = inserted;
      uploadedMediaPaths = {
        localFilePath: stored.localFilePath,
        thumbFilePath: stored.thumbFilePath,
      };
    } else {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) {
        return applyCorsHeaders(bodyResult.response, auth.corsHeaders);
      }
      const parsed = createJsonBlockSchema.safeParse(bodyResult.data);

      if (!parsed.success) {
        return applyCorsHeaders(
          NextResponse.json(
            { error: parsed.error.issues[0]?.message ?? "Invalid block payload." },
            { status: 400 }
          ),
          auth.corsHeaders
        );
      }

      const data = parsed.data;
      targetChannelId = data.channelId ?? null;
      if (targetChannelId) {
        const chErr = await validateTargetChannel(targetChannelId);
        if (chErr) return chErr;
      }

      if (data.kind === "text") {
        const [inserted] = await db
          .insert(blocks)
          .values({
            authorId: owner.id,
            type: "Text",
            origin: "local",
            title: data.title?.trim() || null,
            contentMd: data.contentMd,
            descriptionMd: data.descriptionMd?.trim() || null,
          })
          .returning();
        createdBlock = inserted;
      } else if (data.kind === "url") {
        let scraped;
        try {
          scraped = await scrapeUrl(data.url);
        } catch (err) {
          if (err instanceof SsrfBlockedError) {
            return applyCorsHeaders(
              NextResponse.json({ error: err.message }, { status: 400 }),
              auth.corsHeaders
            );
          }
          return applyCorsHeaders(
            NextResponse.json(
              {
                error:
                  err instanceof Error
                    ? `Unable to scrape URL: ${err.message}`
                    : "Unable to scrape URL.",
              },
              { status: 422 }
            ),
            auth.corsHeaders
          );
        }

        const [inserted] = await db
          .insert(blocks)
          .values({
            authorId: owner.id,
            type: scraped.blockType,
            origin: "local",
            title: data.title?.trim() || scraped.title,
            descriptionMd: data.descriptionMd?.trim() || scraped.description,
            contentMd: scraped.excerptMd,
            sourceUrl: scraped.finalUrl,
            embedHtml: scraped.embedHtml,
            localFilePath: scraped.localFilePath,
            thumbFilePath: scraped.thumbFilePath,
            blurDataUrl: scraped.blurDataUrl,
            mimeType: scraped.mimeType,
            fileSizeBytes: scraped.fileSizeBytes,
            width: scraped.width,
            height: scraped.height,
          })
          .returning();
        createdBlock = inserted;
      } else {
        if (targetChannelId && targetChannelId === data.linkedChannelId) {
          return applyCorsHeaders(
            NextResponse.json(
              { error: "A channel cannot be nested inside itself." },
              { status: 400 }
            ),
            auth.corsHeaders
          );
        }

        const [target] = await db
          .select({
            id: channels.id,
            ownerId: channels.ownerId,
            slug: channels.slug,
            title: channels.title,
            visibility: channels.visibility,
            arenaChannelId: channels.arenaChannelId,
            ownerUsername: users.username,
            blockCount: sql<number>`coalesce((select count(*)::int from connections c where c.channel_id = ${channels.id}), 0)`,
          })
          .from(channels)
          .innerJoin(users, eq(channels.ownerId, users.id))
          .where(eq(channels.id, data.linkedChannelId))
          .limit(1);

        const linkedCollab =
          target && target.ownerId !== owner.id
            ? await getChannelCollaboratorAccess(target.id, owner.id)
            : { isCollaborator: false, canAddBlocks: false };
        if (
          !target ||
          !canViewChannel(
            { ...target, isCollaborator: linkedCollab.isCollaborator },
            owner.id
          )
        ) {
          return applyCorsHeaders(
            NextResponse.json(
              { error: "Referenced channel does not exist." },
              { status: 404 }
            ),
            auth.corsHeaders
          );
        }

        linkedArenaChannelId = target.arenaChannelId ?? null;
        linkedChannel = {
          id: target.id,
          slug: target.slug,
          title: target.title,
          visibility: target.visibility,
          ownerUsername: target.ownerUsername,
          blockCount: Number(target.blockCount ?? 0),
        };

        const [inserted] = await db
          .insert(blocks)
          .values({
            authorId: owner.id,
            type: "Channel",
            origin: "local",
            title: data.title?.trim() || target.title,
            descriptionMd: data.descriptionMd?.trim() || null,
            linkedChannelId: target.id,
          })
          .returning();
        createdBlock = inserted;
      }
    }

    let createdConnection: ConnectionWithBlock | null = null;

    if (targetChannelId) {
      const targetSyncInfo = targetChannelSyncRef.current;
      const pushEligibility = evaluateArenaPushEligibility({
        blockType: createdBlock.type,
        fileSizeBytes: createdBlock.fileSizeBytes,
        mimeType: createdBlock.mimeType,
        localFilePath: createdBlock.localFilePath,
      });
      const isBidirectionalTarget =
        targetSyncInfo?.bridgeSyncMode === "bidirectional" &&
        pushEligibility.eligible;
      const position = await computeNextTopPosition(targetChannelId);
      let [conn] = await db
        .insert(connections)
        .values({
          channelId: targetChannelId,
          blockId: createdBlock.id,
          connectedById: owner.id,
          position,
          isPinned: false,
          syncState: isBidirectionalTarget ? "pending_push" : "local_only",
        })
        .returning();

      if (isBidirectionalTarget) {
        const [markedBlock] = await db
          .update(blocks)
          .set({ syncState: "pending_push", updatedAt: new Date() })
          .where(eq(blocks.id, createdBlock.id))
          .returning();
        if (markedBlock) {
          createdBlock = markedBlock;
        }
      }

      let arenaSync;
      const isOwnTarget =
        Boolean(targetSyncInfo) && targetSyncInfo!.ownerId === owner.id;
      const canCollabWriteThrough =
        Boolean(targetSyncInfo) &&
        !isOwnTarget &&
        targetSyncInfo!.canAddBlocks &&
        Boolean(targetSyncInfo!.arenaChannelId);

      if (targetSyncInfo && (isOwnTarget || canCollabWriteThrough)) {
        if (!pushEligibility.eligible) {
          arenaSync = {
            status: "local_only" as const,
            action: "create_block" as const,
            channelTitle: targetSyncInfo.title,
            reason: pushEligibility.reason ?? undefined,
          };
        } else {
          const writeThrough = await writeThroughCreateBlockToArena({
            userId: owner.id,
            block: {
              id: createdBlock.id,
              type: createdBlock.type,
              title: createdBlock.title,
              descriptionMd: createdBlock.descriptionMd,
              contentMd: createdBlock.contentMd,
              sourceUrl: createdBlock.sourceUrl,
              localFilePath: createdBlock.localFilePath,
              linkedChannelId: createdBlock.linkedChannelId,
              arenaSnapshotJson: createdBlock.arenaSnapshotJson,
            },
            connectionId: conn.id,
            channel: {
              id: targetSyncInfo.id,
              title: targetSyncInfo.title,
              bridgeSyncMode: targetSyncInfo.bridgeSyncMode,
              arenaChannelId: targetSyncInfo.arenaChannelId,
            },
            linkedArenaChannelId,
            allowCollaboratorWrite: canCollabWriteThrough,
          });
          arenaSync = writeThrough.feedback;

          if (writeThrough.synced) {
            createdBlock = {
              ...createdBlock,
              syncState: "synced",
              arenaBlockId: writeThrough.arenaBlockId ?? createdBlock.arenaBlockId,
              arenaSourceUrl:
                writeThrough.arenaSourceUrl ?? createdBlock.arenaSourceUrl,
            };
            conn = {
              ...conn,
              syncState: "synced",
              arenaConnectionId:
                writeThrough.arenaConnectionId ?? conn.arenaConnectionId,
            };
          } else if (writeThrough.needsQueue && isOwnTarget) {
            void scheduleDebouncedUserPush(targetSyncInfo.ownerId);
          }
        }
      }

      await db
        .update(channels)
        .set({ updatedAt: new Date() })
        .where(eq(channels.id, targetChannelId));

      if (uploadedMediaPaths) {
        invalidateMediaAuthCache(uploadedMediaPaths.localFilePath);
        if (uploadedMediaPaths.thumbFilePath) {
          invalidateMediaAuthCache(uploadedMediaPaths.thumbFilePath);
        }
      }

      const blockSummary: BlockSummary = {
        id: createdBlock.id,
        authorId: createdBlock.authorId,
        authorUsername: owner.username,
        authorFullName: owner.fullName,
        type: createdBlock.type,
        origin: createdBlock.origin,
        title: createdBlock.title,
        descriptionMd: createdBlock.descriptionMd,
        contentMd: createdBlock.contentMd,
        sourceUrl: createdBlock.sourceUrl,
        embedHtml: createdBlock.embedHtml,
        altText: createdBlock.altText,
        localFilePath: createdBlock.localFilePath,
        thumbFilePath: createdBlock.thumbFilePath,
        blurDataUrl: createdBlock.blurDataUrl,
        mimeType: createdBlock.mimeType,
        fileSizeBytes: createdBlock.fileSizeBytes,
        width: createdBlock.width,
        height: createdBlock.height,
        linkedChannelId: createdBlock.linkedChannelId,
        linkedChannel,
        arenaBlockId: createdBlock.arenaBlockId,
        arenaSourceUrl: createdBlock.arenaSourceUrl,
        syncState: createdBlock.syncState,
        localVerifiedSha256: createdBlock.localVerifiedSha256,
        onlinePrunedAt: createdBlock.onlinePrunedAt
          ? createdBlock.onlinePrunedAt.toISOString()
          : null,
        protectFromPrune: createdBlock.protectFromPrune,
        createdAt: createdBlock.createdAt.toISOString(),
        updatedAt: createdBlock.updatedAt.toISOString(),
        connectionCount: 1,
        commentCount: 0,
      };

      createdConnection = {
        connectionId: conn.id,
        channelId: conn.channelId,
        blockId: conn.blockId,
        position: conn.position,
        isPinned: conn.isPinned,
        syncState: conn.syncState,
        onlinePrunedAt: conn.onlinePrunedAt
          ? conn.onlinePrunedAt.toISOString()
          : null,
        protectFromPrune: conn.protectFromPrune,
        connectedAt: conn.connectedAt.toISOString(),
        block: blockSummary,
      };

      return applyCorsHeaders(
        NextResponse.json(
          {
            block: blockSummary,
            connection: createdConnection,
            ...(arenaSync ? { arenaSync } : {}),
          },
          { status: 201 }
        ),
        auth.corsHeaders
      );
    }

    if (uploadedMediaPaths) {
      invalidateMediaAuthCache(uploadedMediaPaths.localFilePath);
      if (uploadedMediaPaths.thumbFilePath) {
        invalidateMediaAuthCache(uploadedMediaPaths.thumbFilePath);
      }
    }

    const blockSummary: BlockSummary = {
      id: createdBlock.id,
      authorId: createdBlock.authorId,
      authorUsername: owner.username,
      authorFullName: owner.fullName,
      type: createdBlock.type,
      origin: createdBlock.origin,
      title: createdBlock.title,
      descriptionMd: createdBlock.descriptionMd,
      contentMd: createdBlock.contentMd,
      sourceUrl: createdBlock.sourceUrl,
      embedHtml: createdBlock.embedHtml,
      altText: createdBlock.altText,
      localFilePath: createdBlock.localFilePath,
      thumbFilePath: createdBlock.thumbFilePath,
      blurDataUrl: createdBlock.blurDataUrl,
      mimeType: createdBlock.mimeType,
      fileSizeBytes: createdBlock.fileSizeBytes,
      width: createdBlock.width,
      height: createdBlock.height,
      linkedChannelId: createdBlock.linkedChannelId,
      linkedChannel,
      createdAt: createdBlock.createdAt.toISOString(),
      updatedAt: createdBlock.updatedAt.toISOString(),
      connectionCount: 0,
      commentCount: 0,
    };

    return applyCorsHeaders(
      NextResponse.json({ block: blockSummary }, { status: 201 }),
      auth.corsHeaders
    );
  } catch (error) {
    return applyCorsHeaders(apiErrorResponse(error), corsHeaders);
  }
}
