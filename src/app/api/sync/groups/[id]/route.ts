import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  blocks,
  channels,
  connections,
  mirroredGroupChannels,
  mirroredGroups,
  users,
} from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
  parseJsonBody,
} from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  deleteDemoMirroredGroup,
  updateDemoMirroredGroupMode,
} from "@/lib/demo-store";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import {
  findReferencedMediaPathsInDb,
  INLINE_MEDIA_RECLAIM_LIMIT,
  reclaimMediaPathsWithDbRecheck,
} from "@/lib/media-reclaim";
import {
  cancelQueuedSyncChannelJobs,
  cancelQueuedSyncGroupJobs,
  enqueueReclaimMedia,
} from "@/lib/queue";
import { reclaimUnreferencedMediaFiles } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IN_ARRAY_CHUNK_SIZE = 1000;

function chunkArray<T>(items: T[], size = IN_ARRAY_CHUNK_SIZE): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

const patchMirroredGroupSchema = z
  .object({
    paused: z.boolean().optional(),
    bridgeSyncMode: z.enum(["pull_mirror", "none"]).optional(),
  })
  .refine(
    (data) => data.paused !== undefined || data.bridgeSyncMode !== undefined,
    { message: "Provide either `paused` or `bridgeSyncMode`." }
  );

/**
 * PATCH /api/sync/groups/[id]
 * Pause (`none`) or resume (`pull_mirror`) Autopilot syncing for a mirrored Are.na group.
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
    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = patchMirroredGroupSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Expected `{ paused: boolean }` or `{ bridgeSyncMode: 'pull_mirror' | 'none' }`.",
        },
        { status: 400 }
      );
    }

    const nextMode: "pull_mirror" | "none" =
      parsed.data.bridgeSyncMode !== undefined
        ? parsed.data.bridgeSyncMode
        : parsed.data.paused
          ? "none"
          : "pull_mirror";

    if (isDemoModeEnabled()) {
      const updated = await updateDemoMirroredGroupMode(id, nextMode);
      if (!updated) {
        return NextResponse.json(
          { error: "Mirrored group not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({
        group: updated,
        paused: updated.bridgeSyncMode === "none",
      });
    }

    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: "Invalid mirrored group ID." },
        { status: 400 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to manage mirrored groups.", requiresAuth: true },
        { status: 401 }
      );
    }

    if (!session.user.isLocalOwner && session.user.role !== "admin") {
      return NextResponse.json(
        {
          error:
            "Only the local vault owner or an administrator can manage mirrored groups.",
        },
        { status: 403 }
      );
    }

    const [target] = await db
      .select()
      .from(mirroredGroups)
      .where(eq(mirroredGroups.id, id))
      .limit(1);

    if (!target) {
      return NextResponse.json(
        { error: "Mirrored group not found." },
        { status: 404 }
      );
    }

    if (target.userId !== session.user.id && session.user.role !== "admin") {
      return NextResponse.json(
        { error: "Forbidden." },
        { status: 403 }
      );
    }

    const now = new Date();
    const [updated] = await db
      .update(mirroredGroups)
      .set({
        bridgeSyncMode: nextMode,
        updatedAt: now,
      })
      .where(eq(mirroredGroups.id, target.id))
      .returning();

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(mirroredGroupChannels)
      .where(eq(mirroredGroupChannels.mirroredGroupId, target.id));

    const mirroredChannelCount = Number(countRow?.count ?? 0);

    return NextResponse.json({
      group: {
        id: updated.id,
        arenaGroupId: updated.arenaGroupId,
        slug: updated.slug,
        name: updated.name,
        descriptionMd: updated.descriptionMd,
        avatarPath: updated.avatarPath,
        ownerSlug: updated.ownerSlug,
        ownerName: updated.ownerName,
        memberCount: updated.memberCount,
        channelCount: Math.max(updated.channelCount, mirroredChannelCount),
        mirroredChannelCount,
        bridgeSyncMode: updated.bridgeSyncMode,
        lastSyncedAt: updated.lastSyncedAt
          ? updated.lastSyncedAt.toISOString()
          : null,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
      paused: nextMode === "none",
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

/**
 * DELETE /api/sync/groups/[id]
 * Removes the local mirrored group record AND cleans up group-only external
 * mirrored channels (synthetic external owners, not linked to any other
 * remaining mirrored group), dropping orphan external blocks and reclaiming
 * unreferenced media while preserving user-owned channels and collected blocks.
 * NEVER deletes anything on Are.na.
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
      const result = await deleteDemoMirroredGroup(id);
      if (!result.removed) {
        return NextResponse.json(
          { error: "Mirrored group not found." },
          { status: 404 }
        );
      }
      return NextResponse.json(result);
    }

    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: "Invalid mirrored group ID." },
        { status: 400 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to remove mirrored groups.", requiresAuth: true },
        { status: 401 }
      );
    }

    if (!session.user.isLocalOwner && session.user.role !== "admin") {
      return NextResponse.json(
        {
          error:
            "Only the local vault owner or an administrator can remove mirrored groups.",
        },
        { status: 403 }
      );
    }

    const [target] = await db
      .select()
      .from(mirroredGroups)
      .where(eq(mirroredGroups.id, id))
      .limit(1);

    if (!target) {
      return NextResponse.json(
        { error: "Mirrored group not found." },
        { status: 404 }
      );
    }

    if (target.userId !== session.user.id && session.user.role !== "admin") {
      return NextResponse.json(
        { error: "Forbidden." },
        { status: 403 }
      );
    }

    // Cancel any queued/delayed sync-group jobs before removing local rows
    await cancelQueuedSyncGroupJobs(target.userId, [
      target.slug,
      target.arenaGroupId,
    ]);

    const txResult = await db.transaction(async (tx) => {
      const linkedRows = await tx
        .select({ channelId: mirroredGroupChannels.channelId })
        .from(mirroredGroupChannels)
        .where(eq(mirroredGroupChannels.mirroredGroupId, target.id));

      const linkedChannelIds = Array.from(
        new Set(linkedRows.map((row) => row.channelId))
      );

      // Delete mirrored group row (cascades mirrored_group_channels links)
      await tx.delete(mirroredGroups).where(eq(mirroredGroups.id, target.id));

      const candidatePathsSet = new Set<string>();
      if (target.avatarPath && target.avatarPath.trim()) {
        candidatePathsSet.add(target.avatarPath.trim());
      }

      let removedChannelsCount = 0;
      let removedOrphanBlocks = 0;
      let preservedCollectedBlocks = 0;
      const removedChannelIdentifiers: Array<string | number | null> = [];

      if (linkedChannelIds.length > 0) {
        // Preserve any channel still referenced by another remaining mirrored group
        const sharedChannelIds = new Set<string>();
        for (const chunk of chunkArray(linkedChannelIds)) {
          if (chunk.length === 0) continue;
          const sharedRows = await tx
            .select({ channelId: mirroredGroupChannels.channelId })
            .from(mirroredGroupChannels)
            .where(inArray(mirroredGroupChannels.channelId, chunk));
          for (const row of sharedRows) {
            sharedChannelIds.add(row.channelId);
          }
        }

        const unsharedChannelIds = linkedChannelIds.filter(
          (cid) => !sharedChannelIds.has(cid)
        );

        if (unsharedChannelIds.length > 0) {
          // Only remove synthetic external mirrored channels — NEVER user-owned channels
          const removableChannels: Array<{
            id: string;
            slug: string;
            arenaSlug: string | null;
            arenaChannelId: number | null;
            ownerIsLocalOwner: boolean;
            ownerPasswordHash: string | null;
          }> = [];

          for (const chunk of chunkArray(unsharedChannelIds)) {
            if (chunk.length === 0) continue;
            const rows = await tx
              .select({
                id: channels.id,
                slug: channels.slug,
                arenaSlug: channels.arenaSlug,
                arenaChannelId: channels.arenaChannelId,
                ownerIsLocalOwner: users.isLocalOwner,
                ownerPasswordHash: users.passwordHash,
              })
              .from(channels)
              .innerJoin(users, eq(channels.ownerId, users.id))
              .where(
                and(
                  inArray(channels.id, chunk),
                  ne(channels.ownerId, session.user.id),
                  ne(channels.ownerId, target.userId),
                  isNotNull(channels.arenaChannelId)
                )
              );

            for (const row of rows) {
              const isSyntheticMirrorOwner =
                row.ownerIsLocalOwner === false &&
                row.ownerPasswordHash === null;
              if (isSyntheticMirrorOwner) {
                removableChannels.push(row);
              }
            }
          }

          const removableChannelIds = removableChannels.map((c) => c.id);
          for (const ch of removableChannels) {
            removedChannelIdentifiers.push(
              ch.arenaSlug,
              ch.slug,
              ch.arenaChannelId
            );
          }

          if (removableChannelIds.length > 0) {
            const candidateBlockIdsSet = new Set<string>();
            for (const chunk of chunkArray(removableChannelIds)) {
              if (chunk.length === 0) continue;
              const connRows = await tx
                .select({ blockId: connections.blockId })
                .from(connections)
                .where(inArray(connections.channelId, chunk));
              for (const row of connRows) {
                candidateBlockIdsSet.add(row.blockId);
              }
            }

            // Delete group-only external mirrored channels (cascades their connections)
            for (const chunk of chunkArray(removableChannelIds)) {
              if (chunk.length === 0) continue;
              await tx.delete(channels).where(inArray(channels.id, chunk));
            }
            removedChannelsCount = removableChannelIds.length;

            const candidateBlockIds = Array.from(candidateBlockIdsSet);
            if (candidateBlockIds.length > 0) {
              const stillConnectedSet = new Set<string>();
              for (const chunk of chunkArray(candidateBlockIds)) {
                if (chunk.length === 0) continue;
                const stillRows = await tx
                  .select({ blockId: connections.blockId })
                  .from(connections)
                  .where(inArray(connections.blockId, chunk));
                for (const row of stillRows) {
                  stillConnectedSet.add(row.blockId);
                }
              }

              const unreferencedIds = candidateBlockIds.filter(
                (blockId) => !stillConnectedSet.has(blockId)
              );
              preservedCollectedBlocks =
                candidateBlockIds.length - unreferencedIds.length;

              if (unreferencedIds.length > 0) {
                const deletedRows: Array<{
                  id: string;
                  localFilePath: string | null;
                  thumbFilePath: string | null;
                }> = [];

                for (const chunk of chunkArray(unreferencedIds)) {
                  if (chunk.length === 0) continue;
                  const deletedChunk = await tx
                    .delete(blocks)
                    .where(
                      and(
                        inArray(blocks.id, chunk),
                        ne(blocks.authorId, session.user.id),
                        ne(blocks.authorId, target.userId),
                        eq(blocks.origin, "arena_bridged")
                      )
                    )
                    .returning({
                      id: blocks.id,
                      localFilePath: blocks.localFilePath,
                      thumbFilePath: blocks.thumbFilePath,
                    });
                  deletedRows.push(...deletedChunk);
                }

                removedOrphanBlocks = deletedRows.length;
                preservedCollectedBlocks +=
                  unreferencedIds.length - deletedRows.length;

                for (const row of deletedRows) {
                  if (row.localFilePath?.trim()) {
                    candidatePathsSet.add(row.localFilePath.trim());
                  }
                  if (row.thumbFilePath?.trim()) {
                    candidatePathsSet.add(row.thumbFilePath.trim());
                  }
                }
              }
            }
          }
        }
      }

      const candidatePaths = Array.from(candidatePathsSet);
      let stillReferencedPaths = new Set<string>();
      if (
        candidatePaths.length > 0 &&
        candidatePaths.length <= INLINE_MEDIA_RECLAIM_LIMIT
      ) {
        stillReferencedPaths = await findReferencedMediaPathsInDb(
          candidatePaths,
          tx
        );
      }

      return {
        removedChannelsCount,
        removedOrphanBlocks,
        preservedCollectedBlocks,
        removedChannelIdentifiers,
        candidatePaths,
        stillReferencedPaths,
      };
    });

    if (txResult.removedChannelIdentifiers.length > 0) {
      await cancelQueuedSyncChannelJobs(txResult.removedChannelIdentifiers);
    }

    invalidateMediaAuthCache();

    let removedMediaFiles = 0;
    let freedBytes = 0;
    let backgroundMediaCleanup = false;
    let queuedMediaFiles = 0;

    if (txResult.candidatePaths.length > INLINE_MEDIA_RECLAIM_LIMIT) {
      backgroundMediaCleanup = true;
      queuedMediaFiles = txResult.candidatePaths.length;
      const queued = await enqueueReclaimMedia({
        candidatePaths: txResult.candidatePaths,
        reason: `mirrored-group-delete:${target.id}`,
      });
      if (!queued) {
        const deferredPaths = txResult.candidatePaths;
        setImmediate(() => {
          void reclaimMediaPathsWithDbRecheck(deferredPaths).catch((err) => {
            console.warn(
              `[group-delete] Detached media cleanup warning for group ${target.id}:`,
              err instanceof Error ? err.message : String(err)
            );
          });
        });
      }
    } else if (txResult.candidatePaths.length > 0) {
      const reclaimed = await reclaimUnreferencedMediaFiles({
        candidatePaths: txResult.candidatePaths,
        stillReferencedPaths: txResult.stillReferencedPaths,
      });
      removedMediaFiles = reclaimed.removedFiles;
      freedBytes = reclaimed.freedBytes;
    }

    return NextResponse.json({
      removed: true,
      removedGroupId: target.id,
      removedGroupSlug: target.slug,
      removedGroupName: target.name,
      removedChannelsCount: txResult.removedChannelsCount,
      removedOrphanBlocks: txResult.removedOrphanBlocks,
      preservedCollectedBlocks: txResult.preservedCollectedBlocks,
      removedMediaFiles,
      freedBytes,
      backgroundMediaCleanup,
      queuedMediaFiles,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
