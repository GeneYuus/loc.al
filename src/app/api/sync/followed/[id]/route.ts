import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks, channels, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner, isValidUuid } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  removeDemoFollowedChannelMirror,
  updateDemoFollowedChannelMirror,
} from "@/lib/demo-store";
import { reclaimUnreferencedMediaFiles } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchFollowedMirrorSchema = z.object({
  paused: z.boolean(),
});

/**
 * PATCH /api/sync/followed/[id]
 * Pause or resume pull-mirroring on a followed external Are.na channel without
 * permitting metadata edits to another user's channel (Pass 18 ownership rules
 * on PATCH /api/channels/[slug] remain strictly 403).
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const rawBody = (await request.json().catch(() => null)) as unknown;
    const parsed = patchFollowedMirrorSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Expected `{ paused: boolean }` payload." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      const updated = await updateDemoFollowedChannelMirror(
        id,
        parsed.data.paused
      );
      if (!updated) {
        return NextResponse.json(
          { error: "Followed mirrored channel not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({
        channel: updated,
        paused: updated.bridgeSyncMode === "none",
      });
    }

    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: "Invalid channel ID." },
        { status: 400 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to manage followed mirrored channels.", requiresAuth: true },
        { status: 401 }
      );
    }

    const [target] = await db
      .select({
        id: channels.id,
        ownerId: channels.ownerId,
        arenaChannelId: channels.arenaChannelId,
      })
      .from(channels)
      .where(eq(channels.id, id))
      .limit(1);

    if (!target) {
      return NextResponse.json(
        { error: "Followed mirrored channel not found." },
        { status: 404 }
      );
    }

    if (target.ownerId === session.user.id || target.arenaChannelId === null) {
      return NextResponse.json(
        { error: "This endpoint only manages followed external Are.na mirrors." },
        { status: 403 }
      );
    }

    const nextMode = parsed.data.paused ? "none" : "pull_mirror";
    await db
      .update(channels)
      .set({
        bridgeSyncMode: nextMode,
        updatedAt: new Date(),
      })
      .where(eq(channels.id, target.id));

    const [hydrated] = await db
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
        createdAt: channels.createdAt,
        updatedAt: channels.updatedAt,
        blockCount: sql<number>`coalesce((select count(*)::int from connections c where c.channel_id = ${channels.id}), 0)`,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(eq(channels.id, target.id))
      .limit(1);

    return NextResponse.json({
      channel: hydrated
        ? {
            ...hydrated,
            isOwnChannel: false,
            lastSyncedAt: hydrated.lastSyncedAt
              ? hydrated.lastSyncedAt.toISOString()
              : null,
            createdAt: hydrated.createdAt.toISOString(),
            updatedAt: hydrated.updatedAt.toISOString(),
            blockCount: Number(hydrated.blockCount ?? 0),
          }
        : null,
      paused: nextMode === "none",
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

/**
 * DELETE /api/sync/followed/[id]
 * Removes the local mirror of a followed external Are.na channel and drops any
 * orphan external blocks that only existed in this mirror, while preserving
 * every block that the signed-in user collected into their own channels (or
 * that remains connected to another mirrored channel).
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    const { id } = await context.params;

    if (isDemoModeEnabled()) {
      const result = await removeDemoFollowedChannelMirror(id);
      if (!result.removed) {
        return NextResponse.json(
          { error: "Followed mirrored channel not found." },
          { status: 404 }
        );
      }
      return NextResponse.json(result);
    }

    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: "Invalid channel ID." },
        { status: 400 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to remove followed mirrored channels.", requiresAuth: true },
        { status: 401 }
      );
    }

    const [target] = await db
      .select({
        id: channels.id,
        ownerId: channels.ownerId,
        title: channels.title,
        arenaChannelId: channels.arenaChannelId,
      })
      .from(channels)
      .where(
        and(
          eq(channels.id, id),
          ne(channels.ownerId, session.user.id),
          isNotNull(channels.arenaChannelId)
        )
      )
      .limit(1);

    if (!target) {
      return NextResponse.json(
        { error: "Followed mirrored channel not found." },
        { status: 404 }
      );
    }

    // Gather all block IDs connected to this mirrored channel before dropping it
    const memberConnRows = await db
      .select({ blockId: connections.blockId })
      .from(connections)
      .where(eq(connections.channelId, target.id));

    const candidateBlockIds = Array.from(
      new Set(memberConnRows.map((row) => row.blockId))
    );

    // Delete the mirrored channel (cascades its own connections rows)
    await db.delete(channels).where(eq(channels.id, target.id));

    let removedOrphanBlocks = 0;
    let preservedCollectedBlocks = 0;
    let removedMediaFiles = 0;
    let freedBytes = 0;

    if (candidateBlockIds.length > 0) {
      // Find which candidate blocks still belong to at least one other channel
      const stillConnectedRows = await db
        .select({ blockId: connections.blockId })
        .from(connections)
        .where(inArray(connections.blockId, candidateBlockIds));

      const stillConnectedSet = new Set(
        stillConnectedRows.map((row) => row.blockId)
      );

      const unreferencedIds = candidateBlockIds.filter(
        (blockId) => !stillConnectedSet.has(blockId)
      );
      preservedCollectedBlocks = candidateBlockIds.length - unreferencedIds.length;

      if (unreferencedIds.length > 0) {
        // Delete ONLY local external mirrored blocks not authored by the current user
        // (ZERO remote Are.na API calls — remote content belongs to the external user)
        const deleted = await db
          .delete(blocks)
          .where(
            and(
              inArray(blocks.id, unreferencedIds),
              ne(blocks.authorId, session.user.id),
              eq(blocks.origin, "arena_bridged")
            )
          )
          .returning({
            id: blocks.id,
            localFilePath: blocks.localFilePath,
            thumbFilePath: blocks.thumbFilePath,
          });
        removedOrphanBlocks = deleted.length;
        preservedCollectedBlocks += unreferencedIds.length - deleted.length;

        const candidatePaths = Array.from(
          new Set(
            deleted
              .flatMap((row) => [row.localFilePath, row.thumbFilePath])
              .filter((p): p is string => Boolean(p && p.trim()))
          )
        );

        if (candidatePaths.length > 0) {
          const [remainingBlockRefs, remainingAvatarRefs] = await Promise.all([
            db
              .select({
                localFilePath: blocks.localFilePath,
                thumbFilePath: blocks.thumbFilePath,
              })
              .from(blocks)
              .where(
                or(
                  inArray(blocks.localFilePath, candidatePaths),
                  inArray(blocks.thumbFilePath, candidatePaths)
                )
              ),
            db
              .select({ avatarPath: users.avatarPath })
              .from(users)
              .where(inArray(users.avatarPath, candidatePaths)),
          ]);

          const stillReferencedPaths = new Set<string>();
          for (const ref of remainingBlockRefs) {
            if (ref.localFilePath) {
              stillReferencedPaths.add(
                ref.localFilePath.replace(/\\/g, "/").replace(/^\/+/, "")
              );
            }
            if (ref.thumbFilePath) {
              stillReferencedPaths.add(
                ref.thumbFilePath.replace(/\\/g, "/").replace(/^\/+/, "")
              );
            }
          }
          for (const ref of remainingAvatarRefs) {
            if (ref.avatarPath) {
              stillReferencedPaths.add(
                ref.avatarPath.replace(/\\/g, "/").replace(/^\/+/, "")
              );
            }
          }

          const reclaimed = await reclaimUnreferencedMediaFiles({
            candidatePaths,
            stillReferencedPaths,
          });
          removedMediaFiles = reclaimed.removedFiles;
          freedBytes = reclaimed.freedBytes;
        }
      }
    }

    return NextResponse.json({
      removed: true,
      removedChannelTitle: target.title,
      removedOrphanBlocks,
      preservedCollectedBlocks,
      removedMediaFiles,
      freedBytes,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
