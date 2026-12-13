import { NextRequest, NextResponse } from "next/server";
import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isSafeHttpUrl,
  isValidUuid,
} from "@/lib/api-helpers";
import { extractRemoteChannelsFromSnapshot } from "@/lib/arena-bridge-parser";
import {
  canEditOwnedResource,
  canViewChannel,
  getOptionalSession,
  requireWriteActor,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  deleteDemoBlock,
  getDemoBlockDetail,
  updateDemoBlock,
} from "@/lib/demo-store";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import { isBlockInBidirectionalChannel } from "@/lib/sync-engine";
import type {
  BlockConnectionBacklink,
  BlockDetail,
  CommentWithAuthor,
  LinkedChannelSummary,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateBlockSchema = z.object({
  title: z.string().trim().max(240).nullable().optional(),
  descriptionMd: z.string().max(10_000).nullable().optional(),
  contentMd: z.string().max(100_000).nullable().optional(),
  altText: z.string().trim().max(1000).nullable().optional(),
  sourceUrl: z.string().trim().max(2048).nullable().optional(),
  protectFromPrune: z.boolean().optional(),
});

async function loadBlockDetail(
  blockId: string,
  viewerId: string | null
): Promise<BlockDetail | null> {
  const [row] = await db
    .select({
      block: blocks,
      authorUsername: users.username,
      authorFullName: users.fullName,
    })
    .from(blocks)
    .innerJoin(users, eq(blocks.authorId, users.id))
    .where(eq(blocks.id, blockId))
    .limit(1);

  if (!row) return null;

  let linkedChannel: LinkedChannelSummary | null = null;
  if (row.block.linkedChannelId) {
    const [lr] = await db
      .select({
        id: channels.id,
        ownerId: channels.ownerId,
        slug: channels.slug,
        title: channels.title,
        visibility: channels.visibility,
        ownerUsername: users.username,
        blockCount: sql<number>`coalesce((select count(*)::int from connections c where c.channel_id = ${channels.id}), 0)`,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(eq(channels.id, row.block.linkedChannelId))
      .limit(1);

    if (lr && canViewChannel(lr, viewerId)) {
      linkedChannel = {
        id: lr.id,
        slug: lr.slug,
        title: lr.title,
        visibility: lr.visibility,
        ownerUsername: lr.ownerUsername,
        blockCount: Number(lr.blockCount ?? 0),
      };
    }
  }

  const allBacklinkRows = await db
    .select({
      connectionId: connections.id,
      channelId: channels.id,
      channelOwnerId: channels.ownerId,
      slug: channels.slug,
      title: channels.title,
      visibility: channels.visibility,
      ownerUsername: users.username,
      position: connections.position,
      isPinned: connections.isPinned,
      connectedAt: connections.connectedAt,
      blockCount: sql<number>`coalesce((select count(*)::int from connections c2 where c2.channel_id = ${channels.id}), 0)`,
    })
    .from(connections)
    .innerJoin(channels, eq(connections.channelId, channels.id))
    .innerJoin(users, eq(channels.ownerId, users.id))
    .where(eq(connections.blockId, blockId))
    .orderBy(desc(connections.connectedAt));

  const visibleBacklinkRows = allBacklinkRows.filter((b) =>
    canViewChannel(
      { visibility: b.visibility, ownerId: b.channelOwnerId },
      viewerId
    )
  );

  // If the block is connected exclusively to other users' private channels, hide it completely
  if (
    allBacklinkRows.length > 0 &&
    visibleBacklinkRows.length === 0 &&
    row.block.authorId !== viewerId
  ) {
    return null;
  }

  const backlinks: BlockConnectionBacklink[] = visibleBacklinkRows.map((b) => ({
    connectionId: b.connectionId,
    channelId: b.channelId,
    slug: b.slug,
    title: b.title,
    visibility: b.visibility,
    ownerUsername: b.ownerUsername,
    position: b.position,
    isPinned: b.isPinned,
    connectedAt: b.connectedAt.toISOString(),
    blockCount: Number(b.blockCount ?? 0),
  }));

  const commentRows = await db
    .select({
      id: comments.id,
      blockId: comments.blockId,
      authorId: comments.authorId,
      authorUsername: users.username,
      authorFullName: users.fullName,
      bodyMd: comments.bodyMd,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .innerJoin(users, eq(comments.authorId, users.id))
    .where(eq(comments.blockId, blockId))
    .orderBy(asc(comments.createdAt));

  const hydratedComments: CommentWithAuthor[] = commentRows.map((c) => ({
    id: c.id,
    blockId: c.blockId,
    authorId: c.authorId,
    authorUsername: c.authorUsername,
    authorFullName: c.authorFullName,
    bodyMd: c.bodyMd,
    createdAt: c.createdAt.toISOString(),
  }));

  return {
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
    mimeType: row.block.mimeType,
    fileSizeBytes: row.block.fileSizeBytes,
    width: row.block.width,
    height: row.block.height,
    linkedChannelId: row.block.linkedChannelId,
    linkedChannel,
    arenaBlockId: row.block.arenaBlockId,
    arenaSourceUrl: row.block.arenaSourceUrl,
    remoteChannels: extractRemoteChannelsFromSnapshot(row.block.arenaSnapshotJson),
    syncState: row.block.syncState,
    localVerifiedSha256: row.block.localVerifiedSha256,
    onlinePrunedAt: row.block.onlinePrunedAt
      ? row.block.onlinePrunedAt.toISOString()
      : null,
    protectFromPrune: row.block.protectFromPrune,
    createdAt: row.block.createdAt.toISOString(),
    updatedAt: row.block.updatedAt.toISOString(),
    connectionCount: backlinks.length,
    commentCount: hydratedComments.length,
    connections: backlinks,
    comments: hydratedComments,
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      const detail = await getDemoBlockDetail(id);
      if (!detail) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json({ block: detail });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    const detail = await loadBlockDetail(id, viewerId);
    if (!detail) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    return NextResponse.json({ block: detail });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      const json = await request.json();
      const parsed = updateBlockSchema.safeParse(json);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid block update." },
          { status: 400 }
        );
      }
      if (
        parsed.data.sourceUrl !== undefined &&
        parsed.data.sourceUrl !== null &&
        parsed.data.sourceUrl !== "" &&
        !isSafeHttpUrl(parsed.data.sourceUrl)
      ) {
        return NextResponse.json(
          { error: "Source URL must use http:// or https://." },
          { status: 400 }
        );
      }
      const detail = await updateDemoBlock(id, {
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd,
        contentMd: parsed.data.contentMd,
        altText: parsed.data.altText,
        sourceUrl: parsed.data.sourceUrl,
      });
      if (!detail) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json({ block: detail });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const [existing] = await db
      .select({
        id: blocks.id,
        authorId: blocks.authorId,
        syncState: blocks.syncState,
        onlinePrunedAt: blocks.onlinePrunedAt,
      })
      .from(blocks)
      .where(eq(blocks.id, id))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    if (!canEditOwnedResource(existing.authorId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the block author can edit this block." },
        { status: 403 }
      );
    }

    const json = await request.json();
    const parsed = updateBlockSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid block update." },
        { status: 400 }
      );
    }

    if (
      parsed.data.sourceUrl !== undefined &&
      parsed.data.sourceUrl !== null &&
      parsed.data.sourceUrl !== "" &&
      !isSafeHttpUrl(parsed.data.sourceUrl)
    ) {
      return NextResponse.json(
        { error: "Source URL must use http:// or https://." },
        { status: 400 }
      );
    }

    const updates: Partial<typeof blocks.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (parsed.data.title !== undefined) {
      updates.title = parsed.data.title?.trim() || null;
    }
    if (parsed.data.descriptionMd !== undefined) {
      updates.descriptionMd = parsed.data.descriptionMd?.trim() || null;
    }
    if (parsed.data.contentMd !== undefined) {
      updates.contentMd = parsed.data.contentMd;
    }
    if (parsed.data.altText !== undefined) {
      updates.altText = parsed.data.altText?.trim() || null;
    }
    if (parsed.data.sourceUrl !== undefined) {
      updates.sourceUrl = parsed.data.sourceUrl?.trim() || null;
    }
    if (parsed.data.protectFromPrune !== undefined) {
      updates.protectFromPrune = parsed.data.protectFromPrune;
    }

    const inBidirectional = await isBlockInBidirectionalChannel(
      id,
      writeAuth.actor.id
    );
    const hasContentEdit =
      parsed.data.title !== undefined ||
      parsed.data.descriptionMd !== undefined ||
      parsed.data.contentMd !== undefined ||
      parsed.data.altText !== undefined ||
      parsed.data.sourceUrl !== undefined;

    if (
      inBidirectional &&
      hasContentEdit &&
      existing.syncState !== "archived_local_only" &&
      existing.syncState !== "conflict" &&
      !existing.onlinePrunedAt
    ) {
      updates.syncState = "pending_push";
    }

    const [updated] = await db
      .update(blocks)
      .set(updates)
      .where(eq(blocks.id, id))
      .returning({ id: blocks.id });

    if (!updated) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    if (updates.syncState === "pending_push") {
      void scheduleDebouncedUserPush(writeAuth.actor.id);
    }

    const detail = await loadBlockDetail(id, writeAuth.actor.id);
    return NextResponse.json({ block: detail });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      const deleted = await deleteDemoBlock(id);
      if (!deleted) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json({ deleted: true, id });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const [existing] = await db
      .select({ id: blocks.id, authorId: blocks.authorId })
      .from(blocks)
      .where(eq(blocks.id, id))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    if (!canEditOwnedResource(existing.authorId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the block author can delete this block." },
        { status: 403 }
      );
    }

    const [deleted] = await db
      .delete(blocks)
      .where(eq(blocks.id, id))
      .returning({ id: blocks.id });

    if (!deleted) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
