import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  arenaCredentials,
  channels,
  connections,
  userPreferences,
  users,
} from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  parseJsonBody,
  slugifyTitle,
} from "@/lib/api-helpers";
import {
  getOptionalSession,
  requireWriteActor,
  resolveApiKeyActor,
  visibleChannelSql,
} from "@/lib/auth";
import {
  getCollaboratorAccessMapForChannels,
  type ChannelCollaboratorAccess,
} from "@/lib/channel-collaborators";
import {
  applyCorsHeaders,
  authorizeLocalApiRequest,
  localApiOptionsResponse,
  unauthorizedLocalApiResponse,
} from "@/lib/local-api-auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { createDemoChannel, listDemoChannels } from "@/lib/demo-store";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import type {
  BlockSummary,
  ChannelListSortMode,
  ChannelSummary,
} from "@/lib/types";

function parseChannelListSort(raw: string | null): ChannelListSortMode {
  if (raw === "alpha" || raw === "connections" || raw === "updated") {
    return raw;
  }
  return "updated";
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: NextRequest) {
  return localApiOptionsResponse(request);
}

const createChannelSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(160),
  descriptionMd: z.string().max(10_000).optional().nullable(),
  visibility: z.enum(["open", "closed", "private"]).default("closed"),
  bridgeSyncMode: z.enum(["none", "pull_mirror", "bidirectional"]).optional(),
  protectFromPrune: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  const auth = authorizeLocalApiRequest(request);
  if (!auth.authorized) {
    return unauthorizedLocalApiResponse(auth);
  }
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim() ?? "";
    const visibility = searchParams.get("visibility");
    const includePreviews = searchParams.get("includePreviews") === "true";
    const sort = parseChannelListSort(searchParams.get("sort"));

    if (isDemoModeEnabled()) {
      const demo = await listDemoChannels({ includePreviews, sort });
      const filtered = demo.channels.filter((ch) => {
        if (
          (visibility === "open" ||
            visibility === "closed" ||
            visibility === "private") &&
          ch.visibility !== visibility
        ) {
          return false;
        }
        if (q) {
          const needle = q.toLowerCase();
          return (
            ch.title.toLowerCase().includes(needle) ||
            ch.slug.toLowerCase().includes(needle) ||
            (ch.descriptionMd?.toLowerCase().includes(needle) ?? false)
          );
        }
        return true;
      });
      return applyCorsHeaders(
        NextResponse.json({ channels: filtered, owner: demo.owner }),
        auth.corsHeaders
      );
    }

    const owner = await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const hasValidApiKey = Boolean(request.headers.get("x-local-api-key"));
    const viewerId = session
      ? session.user.id
      : hasValidApiKey
        ? (await resolveApiKeyActor()).id
        : null;

    const conditions = [visibleChannelSql(viewerId)];
    if (q) {
      const pattern = `%${q}%`;
      const searchClause = or(
        ilike(channels.title, pattern),
        ilike(channels.slug, pattern),
        ilike(channels.descriptionMd, pattern)
      );
      if (searchClause) {
        conditions.push(searchClause);
      }
    }
    if (
      visibility === "open" ||
      visibility === "closed" ||
      visibility === "private"
    ) {
      conditions.push(eq(channels.visibility, visibility));
    }

    const channelConnCountSql = sql<number>`(SELECT count(*)::int FROM connections c2 WHERE c2.channel_id = ${channels.id})`;
    const orderByCols =
      sort === "alpha"
        ? [asc(sql`lower(${channels.title})`), desc(channels.updatedAt), asc(channels.id)]
        : sort === "connections"
          ? [desc(channelConnCountSql), desc(channels.updatedAt), asc(channels.id)]
          : [desc(channels.updatedAt), desc(channels.createdAt), asc(channels.id)];

    const rows = await db
      .select({
        id: channels.id,
        ownerId: channels.ownerId,
        ownerUsername: users.username,
        ownerFullName: users.fullName,
        slug: channels.slug,
        title: channels.title,
        descriptionMd: channels.descriptionMd,
        visibility: channels.visibility,
        arenaChannelId: channels.arenaChannelId,
        arenaSlug: channels.arenaSlug,
        bridgeSyncMode: channels.bridgeSyncMode,
        protectFromPrune: channels.protectFromPrune,
        lastSyncedAt: channels.lastSyncedAt,
        localAddedAt: channels.localAddedAt,
        createdAt: channels.createdAt,
        updatedAt: channels.updatedAt,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(...orderByCols);

    const channelIds = rows.map((r) => r.id);
    const blockCountMap = new Map<string, number>();
    const previewsByChannel = new Map<string, BlockSummary[]>();
    const collaboratorAccessMap = new Map<string, ChannelCollaboratorAccess>();

    if (channelIds.length > 0) {
      const countQuery = db
        .select({
          channelId: connections.channelId,
          count: sql<number>`count(*)::int`,
        })
        .from(connections)
        .where(inArray(connections.channelId, channelIds))
        .groupBy(connections.channelId);

      const previewQuery = includePreviews
        ? db.execute<{
            channel_id: string;
            id: string;
            author_id: string;
            author_username: string;
            author_full_name: string | null;
            type: BlockSummary["type"];
            origin: BlockSummary["origin"];
            title: string | null;
            thumb_file_path: string | null;
            blur_data_url: string | null;
            local_file_path: string | null;
            source_url: string | null;
            content_md: string | null;
            local_added_at: Date | string;
            created_at: Date | string;
            updated_at: Date | string;
          }>(sql`
            WITH ranked AS (
              SELECT
                c.channel_id,
                c.block_id,
                ROW_NUMBER() OVER (
                  PARTITION BY c.channel_id
                  ORDER BY c.is_pinned DESC, c.position ASC, c.connected_at DESC
                ) AS rn
              FROM connections c
              WHERE c.channel_id IN (${sql.join(
                channelIds.map((id) => sql`${id}::uuid`),
                sql`, `
              )})
            )
            SELECT
              r.channel_id,
              b.id,
              b.author_id,
              u.username AS author_username,
              u.full_name AS author_full_name,
              b.type,
              b.origin,
              b.title,
              b.thumb_file_path,
              b.blur_data_url,
              b.local_file_path,
              b.source_url,
              left(b.content_md, 400) AS content_md,
              b.local_added_at,
              b.created_at,
              b.updated_at
            FROM ranked r
            INNER JOIN blocks b ON b.id = r.block_id
            INNER JOIN users u ON u.id = b.author_id
            WHERE r.rn <= 4
            ORDER BY r.channel_id, r.rn ASC
          `)
        : Promise.resolve(null);

      const [countRows, previewResult, collabMap] = await Promise.all([
        countQuery,
        previewQuery,
        getCollaboratorAccessMapForChannels(channelIds, viewerId),
      ]);

      for (const cr of countRows) {
        blockCountMap.set(cr.channelId, Number(cr.count ?? 0));
      }

      if (previewResult) {
        for (const pr of previewResult.rows) {
          const list = previewsByChannel.get(pr.channel_id) ?? [];
          list.push({
            id: pr.id,
            authorId: pr.author_id,
            authorUsername: pr.author_username,
            authorFullName: pr.author_full_name,
            type: pr.type,
            origin: pr.origin,
            title: pr.title,
            descriptionMd: null,
            contentMd: pr.content_md,
            sourceUrl: pr.source_url,
            embedHtml: null,
            altText: null,
            localFilePath: pr.local_file_path,
            thumbFilePath: pr.thumb_file_path,
            blurDataUrl: pr.blur_data_url,
            mimeType: null,
            fileSizeBytes: null,
            width: null,
            height: null,
            linkedChannelId: null,
            linkedChannel: null,
            arenaBlockId: null,
            arenaSourceUrl: null,
            localAddedAt:
              pr.local_added_at instanceof Date
                ? pr.local_added_at.toISOString()
                : new Date(pr.local_added_at).toISOString(),
            createdAt:
              pr.created_at instanceof Date
                ? pr.created_at.toISOString()
                : new Date(pr.created_at).toISOString(),
            updatedAt:
              pr.updated_at instanceof Date
                ? pr.updated_at.toISOString()
                : new Date(pr.updated_at).toISOString(),
          });
          previewsByChannel.set(pr.channel_id, list);
        }
      }

      for (const [chId, access] of collabMap.entries()) {
        collaboratorAccessMap.set(chId, access);
      }
    }

    const result: ChannelSummary[] = rows.map((row) => {
      const isOwn = viewerId ? row.ownerId === viewerId : false;
      const collab = !isOwn ? collaboratorAccessMap.get(row.id) : undefined;
      return {
        id: row.id,
        ownerId: row.ownerId,
        ownerUsername: row.ownerUsername,
        ownerFullName: row.ownerFullName,
        slug: row.slug,
        title: row.title,
        descriptionMd: row.descriptionMd,
        visibility: row.visibility,
        arenaChannelId: row.arenaChannelId,
        arenaSlug: row.arenaSlug,
        bridgeSyncMode: row.bridgeSyncMode,
        protectFromPrune: row.protectFromPrune,
        lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
        localAddedAt: row.localAddedAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        blockCount: blockCountMap.get(row.id) ?? 0,
        isOwnChannel: isOwn,
        isCollaborator: !isOwn && Boolean(collab?.isCollaborator),
        canAddBlocks: isOwn || Boolean(collab?.canAddBlocks),
        previewBlocks: includePreviews
          ? (previewsByChannel.get(row.id) ?? [])
          : undefined,
      };
    });

    return applyCorsHeaders(
      NextResponse.json({
        channels: result,
        owner: {
          id: owner.id,
          username: owner.username,
          fullName: owner.fullName,
          avatarPath: owner.avatarPath,
          isLocalOwner: owner.isLocalOwner,
        },
      }),
      auth.corsHeaders
    );
  } catch (error) {
    return applyCorsHeaders(apiErrorResponse(error), auth.corsHeaders);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) return bodyResult.response;
      const parsed = createChannelSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid channel payload." },
          { status: 400 }
        );
      }
      const created = await createDemoChannel({
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd,
        visibility: parsed.data.visibility,
      });
      return NextResponse.json({ channel: created }, { status: 201 });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }
    const { actor, corsHeaders } = writeAuth;

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return applyCorsHeaders(bodyResult.response, corsHeaders);
    }
    const parsed = createChannelSchema.safeParse(bodyResult.data);

    if (!parsed.success) {
      return applyCorsHeaders(
        NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid channel payload." },
          { status: 400 }
        ),
        corsHeaders
      );
    }

    const baseSlug = slugifyTitle(parsed.data.title);
    let slug = baseSlug;

    for (let attempt = 0; attempt < 20; attempt++) {
      const existing = await db
        .select({ id: channels.id })
        .from(channels)
        .where(eq(channels.slug, slug))
        .limit(1);
      if (existing.length === 0) break;
      slug = `${baseSlug}-${attempt + 2}`;
    }

    let resolvedBridgeSyncMode = parsed.data.bridgeSyncMode;
    if (!resolvedBridgeSyncMode) {
      const [[prefs], [cred]] = await Promise.all([
        db
          .select({ autoSyncNewChannels: userPreferences.autoSyncNewChannels })
          .from(userPreferences)
          .where(eq(userPreferences.userId, actor.id))
          .limit(1),
        db
          .select({ scope: arenaCredentials.scope })
          .from(arenaCredentials)
          .where(eq(arenaCredentials.userId, actor.id))
          .limit(1),
      ]);
      if (prefs?.autoSyncNewChannels === true && cred?.scope === "write") {
        resolvedBridgeSyncMode = "bidirectional";
      }
    }

    const [created] = await db
      .insert(channels)
      .values({
        ownerId: actor.id,
        slug,
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd?.trim() || null,
        visibility: parsed.data.visibility,
        ...(resolvedBridgeSyncMode
          ? { bridgeSyncMode: resolvedBridgeSyncMode }
          : {}),
        ...(parsed.data.protectFromPrune !== undefined
          ? { protectFromPrune: parsed.data.protectFromPrune }
          : {}),
      })
      .returning();

    if (created.bridgeSyncMode === "bidirectional") {
      void scheduleDebouncedUserPush(actor.id);
    }

    const summary: ChannelSummary = {
      id: created.id,
      ownerId: created.ownerId,
      ownerUsername: actor.username,
      ownerFullName: actor.fullName,
      slug: created.slug,
      title: created.title,
      descriptionMd: created.descriptionMd,
      visibility: created.visibility,
      arenaChannelId: created.arenaChannelId,
      arenaSlug: created.arenaSlug,
      bridgeSyncMode: created.bridgeSyncMode,
      protectFromPrune: created.protectFromPrune,
      lastSyncedAt: created.lastSyncedAt
        ? created.lastSyncedAt.toISOString()
        : null,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
      blockCount: 0,
      isOwnChannel: true,
      previewBlocks: [],
    };

    return applyCorsHeaders(
      NextResponse.json({ channel: summary }, { status: 201 }),
      corsHeaders
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
