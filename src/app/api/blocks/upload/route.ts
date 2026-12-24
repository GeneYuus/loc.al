import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { blocks, channels, connections } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
} from "@/lib/api-helpers";
import { evaluateArenaPushEligibility } from "@/lib/arena-sync-policy";
import {
  canConnectToChannel,
  canViewChannel,
  requireWriteActor,
} from "@/lib/auth";
import { getChannelCollaboratorAccess } from "@/lib/channel-collaborators";
import {
  DEMO_MAX_UPLOAD_BYTES,
  isDemoModeEnabled,
} from "@/lib/demo-mode";
import { createDemoBlock } from "@/lib/demo-store";
import {
  applyCorsHeaders,
  localApiOptionsResponse,
} from "@/lib/local-api-auth";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import {
  MAX_UPLOAD_BYTES,
  storeMediaStream,
  UploadTooLargeError,
} from "@/lib/storage";
import { writeThroughCreateBlockToArena } from "@/lib/sync-engine";
import type {
  ArenaSyncFeedback,
  BlockSummary,
  BlockType,
  ConnectionWithBlock,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function computeNextTopPosition(channelId: string): Promise<number> {
  const [row] = await db
    .select({ minPos: sql<number | null>`min(${connections.position})` })
    .from(connections)
    .where(eq(connections.channelId, channelId));
  if (row && typeof row.minPos === "number" && Number.isFinite(row.minPos)) {
    return row.minPos - 1024;
  }
  return 0;
}

function decodeHeaderValue(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return decodeURIComponent(trimmed).trim() || null;
  } catch {
    return trimmed;
  }
}

export function OPTIONS(request: NextRequest) {
  return localApiOptionsResponse(request);
}

/**
 * POST /api/blocks/upload
 * Constant-memory binary streaming upload endpoint (up to 500 MB by default).
 * Reads metadata from request headers and pipes `request.body` straight to disk
 * while computing SHA-256 incrementally and blocking executables/scripts/HTML.
 */
export async function POST(request: NextRequest) {
  let corsHeaders: Record<string, string> = {};
  try {
    const filename =
      decodeHeaderValue(request.headers.get("x-file-name")) || "upload.bin";
    const rawChannelId = request.headers.get("x-channel-id")?.trim() || null;
    const titleHeader = decodeHeaderValue(request.headers.get("x-block-title"));
    const descHeader = decodeHeaderValue(
      request.headers.get("x-block-description")
    );
    const altHeader = decodeHeaderValue(request.headers.get("x-block-alt"));

    const effectiveMaxBytes = isDemoModeEnabled()
      ? DEMO_MAX_UPLOAD_BYTES
      : MAX_UPLOAD_BYTES;

    // Fast-fail oversized payloads before allocating any disk temp file
    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredBytes = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes === 0) {
        return NextResponse.json(
          { error: "Cannot upload an empty file." },
          { status: 400 }
        );
      }
      if (Number.isFinite(declaredBytes) && declaredBytes > effectiveMaxBytes) {
        const maxMb = Math.max(1, Math.round(effectiveMaxBytes / (1024 * 1024)));
        return NextResponse.json(
          { error: `File exceeds the ${maxMb} MB upload limit.` },
          { status: 413 }
        );
      }
    }

    if (!request.body) {
      return NextResponse.json(
        { error: "Missing upload stream body." },
        { status: 400 }
      );
    }

    // Demo / preview mode (no Postgres)
    if (isDemoModeEnabled()) {
      let stored;
      try {
        stored = await storeMediaStream(request.body, {
          originalFilename: filename,
          maxBytes: effectiveMaxBytes,
        });
      } catch (err) {
        if (err instanceof UploadTooLargeError) {
          return NextResponse.json({ error: err.message }, { status: 413 });
        }
        return NextResponse.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "Uploaded file was rejected by validation.",
          },
          { status: 400 }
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

      const title = titleHeader || filename || `${blockType} block`;
      const created = await createDemoBlock({
        type: blockType,
        title,
        descriptionMd: descHeader,
        altText: altHeader,
        localFilePath: stored.localFilePath,
        thumbFilePath: stored.thumbFilePath,
        blurDataUrl: stored.blurDataUrl,
        mimeType: stored.mimeType,
        fileSizeBytes: stored.fileSizeBytes,
        width: stored.width,
        height: stored.height,
        channelId: rawChannelId,
      });

      const arenaSync: ArenaSyncFeedback | undefined = !pushEligibility.eligible
        ? {
            status: "local_only",
            action: "created",
            reason: pushEligibility.reason ?? undefined,
          }
        : undefined;

      return NextResponse.json(
        {
          block: created.block,
          ...(created.connection ? { connection: created.connection } : {}),
          ...(arenaSync ? { arenaSync } : {}),
          ...(stored.imageSpecs ? { imageSpecs: stored.imageSpecs } : {}),
        },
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

    let targetChannelSync: {
      id: string;
      ownerId: string;
      title: string;
      bridgeSyncMode: "none" | "pull_mirror" | "bidirectional";
      arenaChannelId: number | null;
      canAddBlocks: boolean;
    } | null = null;

    if (rawChannelId) {
      if (!isValidUuid(rawChannelId)) {
        return applyCorsHeaders(
          NextResponse.json(
            { error: "Invalid channelId format." },
            { status: 400 }
          ),
          corsHeaders
        );
      }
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
        .where(eq(channels.id, rawChannelId))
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
      targetChannelSync = {
        id: targetCh.id,
        ownerId: targetCh.ownerId,
        title: targetCh.title,
        bridgeSyncMode: targetCh.bridgeSyncMode,
        arenaChannelId: targetCh.arenaChannelId,
        canAddBlocks: targetCh.ownerId === owner.id || collabAccess.canAddBlocks,
      };
    }

    let stored;
    try {
      stored = await storeMediaStream(request.body, {
        originalFilename: filename,
        maxBytes: MAX_UPLOAD_BYTES,
      });
    } catch (err) {
      if (err instanceof UploadTooLargeError) {
        return applyCorsHeaders(
          NextResponse.json({ error: err.message }, { status: 413 }),
          corsHeaders
        );
      }
      return applyCorsHeaders(
        NextResponse.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "Uploaded file was rejected by validation.",
          },
          { status: 400 }
        ),
        corsHeaders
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

    const title = titleHeader || filename || `${blockType} block`;
    const [inserted] = await db
      .insert(blocks)
      .values({
        authorId: owner.id,
        type: blockType,
        origin: "local",
        title,
        descriptionMd: descHeader,
        altText: altHeader,
        localFilePath: stored.localFilePath,
        thumbFilePath: stored.thumbFilePath,
        blurDataUrl: stored.blurDataUrl,
        mimeType: stored.mimeType,
        fileSizeBytes: stored.fileSizeBytes,
        width: stored.width,
        height: stored.height,
        localVerifiedSha256: stored.sha256,
        syncState: "local_only",
        arenaSnapshotJson:
          Object.keys(localMediaMeta).length > 0
            ? { localMediaMeta }
            : null,
      })
      .returning();

    let createdBlock = inserted;

    invalidateMediaAuthCache(stored.localFilePath);
    if (stored.thumbFilePath) {
      invalidateMediaAuthCache(stored.thumbFilePath);
    }

    if (rawChannelId && targetChannelSync) {
      const shouldPushToArena =
        targetChannelSync.bridgeSyncMode === "bidirectional" &&
        pushEligibility.eligible;

      const position = await computeNextTopPosition(rawChannelId);
      let [conn] = await db
        .insert(connections)
        .values({
          channelId: rawChannelId,
          blockId: createdBlock.id,
          connectedById: owner.id,
          position,
          isPinned: false,
          syncState: shouldPushToArena ? "pending_push" : "local_only",
        })
        .returning();

      if (shouldPushToArena) {
        const [markedBlock] = await db
          .update(blocks)
          .set({ syncState: "pending_push", updatedAt: new Date() })
          .where(eq(blocks.id, createdBlock.id))
          .returning();
        if (markedBlock) {
          createdBlock = markedBlock;
        }
      }

      let arenaSync: ArenaSyncFeedback | undefined;
      const isOwnTarget = targetChannelSync.ownerId === owner.id;
      const canCollabWriteThrough =
        !isOwnTarget &&
        targetChannelSync.canAddBlocks &&
        Boolean(targetChannelSync.arenaChannelId);

      if (isOwnTarget || canCollabWriteThrough) {
        if (!pushEligibility.eligible) {
          arenaSync = {
            status: "local_only",
            action: "created",
            channelTitle: targetChannelSync.title,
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
              id: targetChannelSync.id,
              title: targetChannelSync.title,
              bridgeSyncMode: targetChannelSync.bridgeSyncMode,
              arenaChannelId: targetChannelSync.arenaChannelId,
            },
            linkedArenaChannelId: null,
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
          } else if (writeThrough.needsQueue) {
            void scheduleDebouncedUserPush(targetChannelSync.ownerId);
          }
        }
      }

      await db
        .update(channels)
        .set({ updatedAt: new Date() })
        .where(eq(channels.id, rawChannelId));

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
        linkedChannel: null,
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

      const createdConnection: ConnectionWithBlock = {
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
        corsHeaders
      );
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
      linkedChannel: null,
      syncState: createdBlock.syncState,
      localVerifiedSha256: createdBlock.localVerifiedSha256,
      createdAt: createdBlock.createdAt.toISOString(),
      updatedAt: createdBlock.updatedAt.toISOString(),
      connectionCount: 0,
      commentCount: 0,
    };

    return applyCorsHeaders(
      NextResponse.json({ block: blockSummary }, { status: 201 }),
      corsHeaders
    );
  } catch (error) {
    return applyCorsHeaders(apiErrorResponse(error), corsHeaders);
  }
}
