import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks, channels, connections, users } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
  parseJsonBody,
} from "@/lib/api-helpers";
import {
  canConnectToChannel,
  canMutateOwnedResource,
  canViewChannel,
  getOptionalSession,
  requireWriteActor,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { getChannelCollaboratorAccess } from "@/lib/channel-collaborators";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  createDemoConnection,
  deleteDemoConnection,
  ensureDemoStoreLoaded,
  getDemoBlockDetail,
  updateDemoConnection,
} from "@/lib/demo-store";
import { withArenaConnectionRetry } from "@/lib/arena-deadlock-retry";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import {
  writeThroughConnectToArena,
  writeThroughDisconnectFromArena,
} from "@/lib/sync-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createConnectionSchema = z.object({
  channelId: z.string().uuid(),
  blockId: z.string().uuid(),
  isPinned: z.boolean().optional(),
  position: z.number().finite().optional(),
});

const patchConnectionSchema = z
  .object({
    connectionId: z.string().uuid().optional(),
    channelId: z.string().uuid().optional(),
    blockId: z.string().uuid().optional(),
    isPinned: z.boolean().optional(),
    position: z.number().finite().optional(),
  })
  .refine(
    (data) => Boolean(data.connectionId || (data.channelId && data.blockId)),
    {
      message: "Provide either connectionId or both channelId and blockId.",
    }
  );

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const blockId = searchParams.get("blockId");
    const linkedChannelId = searchParams.get("linkedChannelId");

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      if (linkedChannelId && isValidUuid(linkedChannelId)) {
        const channelBlockIds = new Set(
          store.blocks
            .filter(
              (b) => b.type === "Channel" && b.linkedChannelId === linkedChannelId
            )
            .map((b) => b.id)
        );
        const rows = store.connections
          .filter((c) => channelBlockIds.has(c.blockId))
          .map((c) => {
            const ch = store.channels.find((chItem) => chItem.id === c.channelId);
            if (!ch) return null;
            return {
              connectionId: c.id,
              channelId: ch.id,
              blockId: c.blockId,
              slug: ch.slug,
              title: ch.title,
              visibility: ch.visibility,
              ownerUsername: ch.ownerUsername || store.user.username,
              position: c.position,
              isPinned: c.isPinned,
              connectedAt: c.connectedAt,
            };
          })
          .filter((r): r is NonNullable<typeof r> => Boolean(r));
        return NextResponse.json({ connections: rows });
      }
      if (!blockId || !isValidUuid(blockId)) {
        return NextResponse.json(
          {
            error:
              "Valid blockId or linkedChannelId query parameter is required.",
          },
          { status: 400 }
        );
      }
      const detail = await getDemoBlockDetail(blockId);
      return NextResponse.json({ connections: detail?.connections ?? [] });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    if (linkedChannelId && isValidUuid(linkedChannelId)) {
      const rows = await db
        .select({
          connectionId: connections.id,
          channelId: channels.id,
          blockId: connections.blockId,
          slug: channels.slug,
          title: channels.title,
          visibility: channels.visibility,
          ownerUsername: users.username,
          position: connections.position,
          isPinned: connections.isPinned,
          connectedAt: connections.connectedAt,
        })
        .from(connections)
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .innerJoin(channels, eq(connections.channelId, channels.id))
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(
          and(
            eq(blocks.type, "Channel"),
            eq(blocks.linkedChannelId, linkedChannelId),
            visibleChannelSql(viewerId)
          )
        )
        .orderBy(desc(connections.connectedAt));

      return NextResponse.json({
        connections: rows.map((r) => ({
          ...r,
          connectedAt: r.connectedAt.toISOString(),
        })),
      });
    }

    if (!blockId || !isValidUuid(blockId)) {
      return NextResponse.json(
        { error: "Valid blockId or linkedChannelId query parameter is required." },
        { status: 400 }
      );
    }

    const rows = await db
      .select({
        connectionId: connections.id,
        channelId: channels.id,
        slug: channels.slug,
        title: channels.title,
        visibility: channels.visibility,
        ownerUsername: users.username,
        position: connections.position,
        isPinned: connections.isPinned,
        connectedAt: connections.connectedAt,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(
        and(eq(connections.blockId, blockId), visibleChannelSql(viewerId))
      )
      .orderBy(desc(connections.connectedAt));

    return NextResponse.json({
      connections: rows.map((r) => ({
        ...r,
        connectedAt: r.connectedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const body = await parseJsonBody(request);
      if (!body.ok) return body.response;
      const parsed = createConnectionSchema.safeParse(body.data);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid connection payload.",
          },
          { status: 400 }
        );
      }
      const store = await ensureDemoStoreLoaded();
      const targetDemoChannel = store.channels.find(
        (c) => c.id === parsed.data.channelId
      );
      if (!targetDemoChannel) {
        return NextResponse.json(
          { error: "Target channel not found." },
          { status: 404 }
        );
      }
      if (targetDemoChannel.ownerId !== store.user.id) {
        return NextResponse.json(
          {
            error:
              "You cannot connect blocks into another user's read-only mirrored channel.",
          },
          { status: 403 }
        );
      }
      const created = await createDemoConnection({
        channelId: parsed.data.channelId,
        blockId: parsed.data.blockId,
      });
      if (parsed.data.isPinned !== undefined || parsed.data.position !== undefined) {
        await updateDemoConnection({
          connectionId: created.connection.connectionId,
          isPinned: parsed.data.isPinned,
          position: parsed.data.position,
        });
      }
      return NextResponse.json(
        {
          connection: {
            id: created.connection.connectionId,
            channelId: created.connection.channelId,
            blockId: created.connection.blockId,
            position: parsed.data.position ?? created.connection.position,
            isPinned: parsed.data.isPinned ?? created.connection.isPinned,
            connectedAt: created.connection.connectedAt,
          },
          ...(created.alreadyConnected ? { alreadyConnected: true } : {}),
        },
        { status: created.alreadyConnected ? 200 : 201 }
      );
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }
    const owner = writeAuth.actor;

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = createConnectionSchema.safeParse(body.data);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid connection payload." },
        { status: 400 }
      );
    }

    const { channelId, blockId, isPinned } = parsed.data;

    // Verify both channel and block exist and caller may connect to target channel
    const [targetChannel] = await db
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
      targetChannel && targetChannel.ownerId !== owner.id
        ? await getChannelCollaboratorAccess(targetChannel.id, owner.id)
        : { isCollaborator: false, canAddBlocks: false };
    const targetWithCollab = targetChannel
      ? {
          ...targetChannel,
          isCollaborator: collabAccess.isCollaborator,
          canAddBlocks: collabAccess.canAddBlocks,
        }
      : null;

    if (!targetWithCollab || !canViewChannel(targetWithCollab, owner.id)) {
      return NextResponse.json(
        { error: "Target channel not found." },
        { status: 404 }
      );
    }
    if (!canConnectToChannel(targetWithCollab, owner)) {
      return NextResponse.json(
        { error: "You do not have permission to connect blocks to this channel." },
        { status: 403 }
      );
    }

    const [targetBlock] = await db
      .select({
        id: blocks.id,
        type: blocks.type,
        arenaBlockId: blocks.arenaBlockId,
        linkedChannelId: blocks.linkedChannelId,
        syncState: blocks.syncState,
        onlinePrunedAt: blocks.onlinePrunedAt,
      })
      .from(blocks)
      .where(and(eq(blocks.id, blockId), visibleBlockSql(owner.id)))
      .limit(1);
    if (!targetBlock) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    if (targetBlock.linkedChannelId === channelId) {
      return NextResponse.json(
        { error: "Cannot connect a channel block to itself." },
        { status: 400 }
      );
    }

    // Check if already connected
    const [existing] = await db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.channelId, channelId),
          eq(connections.blockId, blockId)
        )
      )
      .limit(1);

    if (existing) {
      return NextResponse.json({
        connection: {
          ...existing,
          connectedAt: existing.connectedAt.toISOString(),
        },
        alreadyConnected: true,
      });
    }

    let position = parsed.data.position;
    if (position === undefined) {
      const [posRow] = await db
        .select({ minPos: sql<number | null>`min(${connections.position})` })
        .from(connections)
        .where(eq(connections.channelId, channelId));
      position =
        posRow?.minPos !== null && posRow?.minPos !== undefined
          ? Number(posRow.minPos) - 1000
          : 1000;
    }

    const isBidirectional = targetChannel.bridgeSyncMode === "bidirectional";
    const insertedRows = await withArenaConnectionRetry(
      () =>
        db
          .insert(connections)
          .values({
            channelId,
            blockId,
            connectedById: owner.id,
            position,
            isPinned: isPinned ?? false,
            syncState: isBidirectional ? "pending_push" : "local_only",
          })
          .onConflictDoNothing({
            target: [connections.channelId, connections.blockId],
          })
          .returning(),
      { lockKey: `local-conn:${channelId}` }
    );

    const created = insertedRows[0];
    if (!created) {
      // Another concurrent request created this exact connection simultaneously
      const [racedExisting] = await db
        .select()
        .from(connections)
        .where(
          and(
            eq(connections.channelId, channelId),
            eq(connections.blockId, blockId)
          )
        )
        .limit(1);
      if (racedExisting) {
        return NextResponse.json({
          connection: {
            ...racedExisting,
            connectedAt: racedExisting.connectedAt.toISOString(),
          },
          alreadyConnected: true,
        });
      }
      return NextResponse.json(
        { error: "Failed to persist connection." },
        { status: 500 }
      );
    }

    let connectableId: number | null = targetBlock.arenaBlockId;
    const connectableType: "Block" | "Channel" =
      targetBlock.type === "Channel" ? "Channel" : "Block";

    if (connectableType === "Channel" && targetBlock.linkedChannelId) {
      const [linkedCh] = await db
        .select({ arenaChannelId: channels.arenaChannelId })
        .from(channels)
        .where(eq(channels.id, targetBlock.linkedChannelId))
        .limit(1);
      connectableId = linkedCh?.arenaChannelId ?? null;
    }

    if (isBidirectional) {
      if (targetBlock.syncState === "local_only" && !targetBlock.onlinePrunedAt) {
        await db
          .update(blocks)
          .set({ syncState: "pending_push", updatedAt: new Date() })
          .where(eq(blocks.id, blockId));
      }
    }

    const isOwnTargetChannel = targetChannel.ownerId === owner.id;
    const canWriteThroughCollab =
      !isOwnTargetChannel &&
      collabAccess.canAddBlocks &&
      Boolean(targetChannel.arenaChannelId);
    const writeThrough =
      isOwnTargetChannel || canWriteThroughCollab
        ? await writeThroughConnectToArena({
            userId: owner.id,
            connectionId: created.id,
            channel: {
              id: targetChannel.id,
              title: targetChannel.title,
              bridgeSyncMode: targetChannel.bridgeSyncMode,
              arenaChannelId: targetChannel.arenaChannelId,
            },
            connectableId,
            connectableType,
            allowCollaboratorWrite: canWriteThroughCollab,
          })
        : null;

    if (writeThrough?.needsQueue && isOwnTargetChannel) {
      void scheduleDebouncedUserPush(targetChannel.ownerId);
    }

    await db
      .update(channels)
      .set({ updatedAt: new Date() })
      .where(eq(channels.id, channelId));

    invalidateMediaAuthCache();

    return NextResponse.json(
      {
        connection: {
          ...created,
          syncState:
            writeThrough?.feedback.status === "synced"
              ? "synced"
              : created.syncState,
          arenaConnectionId:
            writeThrough?.arenaConnectionId ?? created.arenaConnectionId,
          connectedAt: created.connectedAt.toISOString(),
        },
        ...(writeThrough ? { arenaSync: writeThrough.feedback } : {}),
      },
      { status: 201 }
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const body = await parseJsonBody(request);
      if (!body.ok) return body.response;
      const parsed = patchConnectionSchema.safeParse(body.data);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid connection update.",
          },
          { status: 400 }
        );
      }
      const store = await ensureDemoStoreLoaded();
      const target = parsed.data.connectionId
        ? store.connections.find((c) => c.id === parsed.data.connectionId)
        : store.connections.find(
            (c) =>
              c.channelId === parsed.data.channelId &&
              c.blockId === parsed.data.blockId
          );
      if (!target) {
        return NextResponse.json(
          { error: "Connection not found." },
          { status: 404 }
        );
      }
      const targetCh = store.channels.find((c) => c.id === target.channelId);
      if (targetCh && targetCh.ownerId !== store.user.id) {
        return NextResponse.json(
          { error: "Only the channel owner can reorder or pin blocks here." },
          { status: 403 }
        );
      }
      await updateDemoConnection({
        connectionId: target.id,
        isPinned: parsed.data.isPinned,
        position: parsed.data.position,
      });
      return NextResponse.json({
        connection: {
          ...target,
        },
      });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = patchConnectionSchema.safeParse(body.data);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid connection update." },
        { status: 400 }
      );
    }

    const updates: Partial<typeof connections.$inferInsert> = {};
    if (parsed.data.isPinned !== undefined) {
      updates.isPinned = parsed.data.isPinned;
    }
    if (parsed.data.position !== undefined) {
      updates.position = parsed.data.position;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: "No updatable fields provided." },
        { status: 400 }
      );
    }

    const whereClause = parsed.data.connectionId
      ? eq(connections.id, parsed.data.connectionId)
      : and(
          eq(connections.channelId, parsed.data.channelId!),
          eq(connections.blockId, parsed.data.blockId!)
        );

    const [existingConn] = await db
      .select({
        id: connections.id,
        channelId: connections.channelId,
        channelOwnerId: channels.ownerId,
        bridgeSyncMode: channels.bridgeSyncMode,
        syncState: connections.syncState,
        onlinePrunedAt: connections.onlinePrunedAt,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .where(whereClause)
      .limit(1);

    if (!existingConn) {
      return NextResponse.json(
        { error: "Connection not found." },
        { status: 404 }
      );
    }

    if (!canMutateOwnedResource(existingConn.channelOwnerId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the channel owner can reorder or pin blocks here." },
        { status: 403 }
      );
    }

    if (
      existingConn.bridgeSyncMode === "bidirectional" &&
      existingConn.syncState !== "archived_local_only" &&
      !existingConn.onlinePrunedAt
    ) {
      updates.syncState = "pending_push";
    }

    const [updated] = await db
      .update(connections)
      .set(updates)
      .where(eq(connections.id, existingConn.id))
      .returning();

    if (!updated) {
      return NextResponse.json(
        { error: "Connection not found." },
        { status: 404 }
      );
    }

    if (updates.syncState === "pending_push") {
      void scheduleDebouncedUserPush(existingConn.channelOwnerId);
    }

    await db
      .update(channels)
      .set({ updatedAt: new Date() })
      .where(eq(channels.id, updated.channelId));

    return NextResponse.json({
      connection: {
        ...updated,
        connectedAt: updated.connectedAt.toISOString(),
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    let connectionId = searchParams.get("connectionId");
    let channelId = searchParams.get("channelId");
    let blockId = searchParams.get("blockId");
    let linkedChannelId = searchParams.get("linkedChannelId");

    if (!connectionId && (!channelId || (!blockId && !linkedChannelId))) {
      try {
        const body = (await request.json()) as {
          connectionId?: string;
          channelId?: string;
          blockId?: string;
          linkedChannelId?: string;
        };
        connectionId = body.connectionId ?? null;
        channelId = body.channelId ?? null;
        blockId = body.blockId ?? null;
        linkedChannelId = body.linkedChannelId ?? null;
      } catch {
        // No JSON body provided
      }
    }

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      let targetConn = connectionId
        ? store.connections.find((c) => c.id === connectionId)
        : channelId && blockId
          ? store.connections.find(
              (c) => c.channelId === channelId && c.blockId === blockId
            )
          : undefined;

      if (!targetConn && channelId && linkedChannelId) {
        const channelBlockIds = new Set(
          store.blocks
            .filter(
              (b) => b.type === "Channel" && b.linkedChannelId === linkedChannelId
            )
            .map((b) => b.id)
        );
        targetConn = store.connections.find(
          (c) => c.channelId === channelId && channelBlockIds.has(c.blockId)
        );
      }

      if (!targetConn) {
        return NextResponse.json(
          { error: "Connection not found." },
          { status: 404 }
        );
      }

      const targetCh = store.channels.find((c) => c.id === targetConn.channelId);
      if (targetCh && targetCh.ownerId !== store.user.id) {
        return NextResponse.json(
          {
            error:
              "You cannot disconnect blocks from another user's read-only channel.",
          },
          { status: 403 }
        );
      }

      await deleteDemoConnection({ connectionId: targetConn.id });
      return NextResponse.json({
        deleted: true,
        connectionId: targetConn.id,
        channelId: targetConn.channelId,
        blockId: targetConn.blockId,
      });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    let whereClause;
    if (connectionId && isValidUuid(connectionId)) {
      whereClause = eq(connections.id, connectionId);
    } else if (
      channelId &&
      blockId &&
      isValidUuid(channelId) &&
      isValidUuid(blockId)
    ) {
      whereClause = and(
        eq(connections.channelId, channelId),
        eq(connections.blockId, blockId)
      );
    } else if (
      channelId &&
      linkedChannelId &&
      isValidUuid(channelId) &&
      isValidUuid(linkedChannelId)
    ) {
      const matching = await db
        .select({ id: connections.id })
        .from(connections)
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .where(
          and(
            eq(connections.channelId, channelId),
            eq(blocks.type, "Channel"),
            eq(blocks.linkedChannelId, linkedChannelId)
          )
        )
        .limit(1);

      if (!matching[0]) {
        return NextResponse.json(
          { error: "Channel nesting connection not found." },
          { status: 404 }
        );
      }
      whereClause = eq(connections.id, matching[0].id);
    } else {
      return NextResponse.json(
        {
          error:
            "Provide a valid connectionId, channelId+blockId, or channelId+linkedChannelId.",
        },
        { status: 400 }
      );
    }

    const [existingConn] = await db
      .select({
        id: connections.id,
        channelId: connections.channelId,
        blockId: connections.blockId,
        connectedById: connections.connectedById,
        arenaConnectionId: connections.arenaConnectionId,
        syncState: connections.syncState,
        onlinePrunedAt: connections.onlinePrunedAt,
        channelOwnerId: channels.ownerId,
        bridgeSyncMode: channels.bridgeSyncMode,
        channelTitle: channels.title,
        arenaChannelId: channels.arenaChannelId,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .where(whereClause)
      .limit(1);

    if (!existingConn) {
      return NextResponse.json(
        { error: "Connection not found." },
        { status: 404 }
      );
    }

    if (
      !canMutateOwnedResource(existingConn.channelOwnerId, writeAuth.actor) &&
      existingConn.connectedById !== writeAuth.actor.id
    ) {
      return NextResponse.json(
        { error: "You do not have permission to disconnect this block." },
        { status: 403 }
      );
    }

    const [deleted] = await db
      .delete(connections)
      .where(eq(connections.id, existingConn.id))
      .returning({
        id: connections.id,
        channelId: connections.channelId,
        blockId: connections.blockId,
      });

    if (!deleted) {
      return NextResponse.json(
        { error: "Connection not found." },
        { status: 404 }
      );
    }

    const arenaSync =
      existingConn.channelOwnerId === writeAuth.actor.id
        ? await writeThroughDisconnectFromArena({
            userId: writeAuth.actor.id,
            bridgeSyncMode: existingConn.bridgeSyncMode,
            arenaConnectionId: existingConn.arenaConnectionId,
            arenaChannelId: existingConn.arenaChannelId,
            syncState: existingConn.syncState,
            onlinePrunedAt: existingConn.onlinePrunedAt,
            channelTitle: existingConn.channelTitle,
          })
        : undefined;

    await db
      .update(channels)
      .set({ updatedAt: new Date() })
      .where(eq(channels.id, deleted.channelId));

    invalidateMediaAuthCache();

    return NextResponse.json({
      deleted: true,
      connectionId: deleted.id,
      channelId: deleted.channelId,
      blockId: deleted.blockId,
      ...(arenaSync ? { arenaSync } : {}),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
