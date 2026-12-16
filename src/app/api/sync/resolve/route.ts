import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  connections,
} from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  parseJsonBody,
} from "@/lib/api-helpers";
import {
  canMutateOwnedResource,
  getOptionalSession,
  isAllowedCookieOrigin,
} from "@/lib/auth";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import {
  canRunPushSyncForScope,
  extractPendingRemoteConflict,
} from "@/lib/sync-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const resolveActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("keep_local"),
    blockId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("accept_remote"),
    blockId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("restore_archived"),
    connectionId: z.string().uuid(),
  }),
]);

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to resolve sync conflicts or restore archived items." },
        { status: 401 }
      );
    }

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = resolveActionSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid sync action." },
        { status: 400 }
      );
    }

    const data = parsed.data;

    if (data.action === "keep_local" || data.action === "accept_remote") {
      const [blockRow] = await db
        .select()
        .from(blocks)
        .where(eq(blocks.id, data.blockId))
        .limit(1);

      if (!blockRow) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      if (!canMutateOwnedResource(blockRow.authorId, session.user)) {
        return NextResponse.json(
          { error: "You do not have permission to resolve this block." },
          { status: 403 }
        );
      }

      const existingSnapshot =
        blockRow.arenaSnapshotJson &&
        typeof blockRow.arenaSnapshotJson === "object"
          ? { ...(blockRow.arenaSnapshotJson as Record<string, unknown>) }
          : {};

      if (data.action === "keep_local") {
        delete existingSnapshot.pendingRemoteConflict;
        await db
          .update(blocks)
          .set({
            syncState: "pending_push",
            arenaSnapshotJson: existingSnapshot,
            updatedAt: new Date(),
          })
          .where(eq(blocks.id, blockRow.id));

        void scheduleDebouncedUserPush(session.user.id);

        return NextResponse.json({
          resolved: true,
          action: "keep_local",
          blockId: blockRow.id,
          syncState: "pending_push",
        });
      }

      // accept_remote
      const remoteDraft = extractPendingRemoteConflict(
        blockRow.arenaSnapshotJson
      );
      if (!remoteDraft) {
        return NextResponse.json(
          { error: "No pending remote conflict snapshot found on this block." },
          { status: 400 }
        );
      }

      delete existingSnapshot.pendingRemoteConflict;
      existingSnapshot.syncBaseline = {
        title: remoteDraft.title,
        descriptionMd: remoteDraft.descriptionMd,
        contentMd: remoteDraft.contentMd,
        remoteUpdatedAt: remoteDraft.remoteUpdatedAt,
      };

      await db
        .update(blocks)
        .set({
          title: remoteDraft.title,
          descriptionMd: remoteDraft.descriptionMd,
          contentMd: remoteDraft.contentMd,
          syncState: "synced",
          arenaSnapshotJson: existingSnapshot,
          updatedAt: new Date(),
        })
        .where(eq(blocks.id, blockRow.id));

      return NextResponse.json({
        resolved: true,
        action: "accept_remote",
        blockId: blockRow.id,
        syncState: "synced",
      });
    }

    // restore_archived
    const [cred] = await db
      .select({ scope: arenaCredentials.scope })
      .from(arenaCredentials)
      .where(eq(arenaCredentials.userId, session.user.id))
      .limit(1);

    const scopeCheck = canRunPushSyncForScope(cred?.scope);
    if (!scopeCheck.allowed) {
      return NextResponse.json(
        {
          error:
            scopeCheck.notice ??
            "A write-scoped Are.na token is required to restore archived blocks back to Are.na.",
        },
        { status: 403 }
      );
    }

    const [row] = await db
      .select({
        connectionId: connections.id,
        channelId: channels.id,
        channelOwnerId: channels.ownerId,
        bridgeSyncMode: channels.bridgeSyncMode,
        blockId: blocks.id,
        blockSyncState: blocks.syncState,
        blockOnlinePrunedAt: blocks.onlinePrunedAt,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .where(eq(connections.id, data.connectionId))
      .limit(1);

    if (!row) {
      return NextResponse.json(
        { error: "Archived connection not found." },
        { status: 404 }
      );
    }

    if (!canMutateOwnedResource(row.channelOwnerId, session.user)) {
      return NextResponse.json(
        { error: "You do not have permission to restore this connection." },
        { status: 403 }
      );
    }

    if (row.bridgeSyncMode !== "bidirectional") {
      return NextResponse.json(
        {
          error:
            "Switch this channel to Bidirectional sync mode first before restoring archived items to Are.na.",
        },
        { status: 400 }
      );
    }

    await db
      .update(connections)
      .set({
        syncState: "pending_push",
        onlinePrunedAt: null,
        arenaConnectionId: null,
      })
      .where(eq(connections.id, row.connectionId));

    if (row.blockSyncState === "archived_local_only" || row.blockOnlinePrunedAt) {
      await db
        .update(blocks)
        .set({
          syncState: "pending_push",
          onlinePrunedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(blocks.id, row.blockId));
    }

    void scheduleDebouncedUserPush(session.user.id);

    return NextResponse.json({
      restored: true,
      connectionId: row.connectionId,
      blockId: row.blockId,
      syncState: "pending_push",
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
