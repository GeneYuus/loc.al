import { createHash } from "node:crypto";
import path from "node:path";
import {
  ArenaApiError,
  ArenaNotFoundError,
  type Block as ArenaBlock,
  type Channel as ArenaChannel,
} from "@aredotna/sdk";
import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";

type ArenaChannelVisibility = "public" | "closed" | "private";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  comments,
  connections,
  dismissedFollowedChannels,
  mirroredGroupChannels,
  mirroredGroups,
  syncRuns,
  userPreferences,
  users,
} from "@/db/schema";
import {
  sanitizeWriteThroughErrorReason,
  withArenaConnectionRetry,
} from "@/lib/arena-deadlock-retry";
import { evaluateArenaPushEligibility } from "@/lib/arena-sync-policy";
import { slugifyTitle } from "@/lib/db-bootstrap";
import {
  buildArenaBlockUrl,
  mapArenaBlockType,
  mapArenaVisibility,
} from "@/lib/arena-bridge-parser";
import {
  channelHasSyncStampedConnections,
  ensureExternalArenaPlaceholderUser,
  isRemoteIdentityLocalOwner,
  repairSyncedTimestamps,
  syncArenaChannel,
  type RemoteIdentityCandidate,
} from "@/lib/arena-bridge-core";
import { resolveArenaTokenForUser } from "@/lib/arena-credentials";
import {
  mirrorArenaAvatarToLocal,
  syncLocalUserWithArenaIdentity,
} from "@/lib/arena-identity";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { extractArenaAvatarUrl, extractArenaBio } from "@/lib/arena-oauth";
import { syncArenaSocialGraph } from "@/lib/arena-social-sync";
import {
  detectArenaRemoteCollaboratorCanAdd,
  discoverArenaUserProfileChannels,
  upsertChannelCollaborator,
} from "@/lib/channel-collaborators";
import {
  parseArenaTimestamp,
  resolveCanonicalBlockTimestamps,
  resolveCanonicalChannelTimestamps,
  resolveCanonicalConnectionTime,
} from "@/lib/arena-timestamps";
import {
  createArenaV3Client,
  DEFAULT_INTERACTIVE_PER,
  type ArenaV3Client,
} from "@/lib/arena-v3-client";
import {
  DEFAULT_PRUNE_INTERVAL_MINUTES,
  DEFAULT_SYNC_INTERVAL_MINUTES,
} from "@/lib/autopilot";
import { inferCanonicalBlockClassification } from "@/lib/block-media";
import { BLOCK_REPAIR_VERSION, repairDatabaseBlocks } from "@/lib/block-repair";
import { sanitizeEmbedHtml, ssrfSafeFetch } from "@/lib/scraper";
import {
  generateBlurDataUrlFromMediaPath,
  mediaFileExistsAndNonEmpty,
  readMediaFile,
  storeMediaBuffer,
  verifyMediaFileSha256,
} from "@/lib/storage";
import { shouldSkipNonOwnedMediaMirror } from "@/lib/media-storage-cap";
import {
  CANONICAL_POSITION_ORDER_VERSION,
  isActiveSyncRunFresh,
  isBlockSyncUpToDate,
  isChannelSyncUpToDate,
  mapArenaPositionToLocalPosition,
  parseIsoTimestampMs,
} from "@/lib/sync-dedupe";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaSyncFeedback,
  ArenaTokenScope,
  BridgeJobProgress,
  BridgeSyncMode,
  SyncConflictRemoteDraft,
  SyncRunDirection,
  SyncState,
} from "@/lib/types";

import { isSafeHttpUrl } from "@/lib/media-url";

if (typeof window !== "undefined") {
  throw new Error("sync-engine must never be imported in client code.");
}

const MAX_IMAGE_MIRROR_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENT_MIRROR_BYTES = 50 * 1024 * 1024;
const PULL_PAGE_PACING_MS = 180;
const LEGACY_REPAIR_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SOCIAL_GRAPH_SYNC_INTERVAL_MS = 10 * 60 * 1000;
const lastRepairRunByUser = new Map<string, number>();
const lastSocialSyncByUser = new Map<string, number>();

export const READ_ONLY_PUSH_SKIP_NOTICE =
  "Your Are.na token has read-only scope. Pull archiving works normally, while push sync is skipped until you connect a write-scoped token in /setup.";

export interface SyncBaselineSnapshot {
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  remoteUpdatedAt: string | null;
}

export interface PullSyncResult {
  syncRunId: string;
  channelsSynced: number;
  channelsSkippedUnchanged: number;
  blocksPulled: number;
  mediaArchived: number;
  connectionsArchived: number;
  conflictsDetected: number;
  notice: string | null;
}

export interface PushSyncResult {
  syncRunId: string;
  channelsSynced: number;
  blocksPushed: number;
  connectionsPushed: number;
  commentsPushed: number;
  skippedArchivedOrPruned: number;
  skippedReadOnly: boolean;
  notice: string | null;
}

export interface BidirectionalSyncResult {
  syncRunId: string;
  pull: PullSyncResult;
  push: PushSyncResult;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function mapLocalVisibilityToArena(
  visibility: ChannelVisibility
): ArenaChannelVisibility {
  if (visibility === "open") return "public";
  if (visibility === "private") return "private";
  return "closed";
}

export const INTERACTIVE_WRITE_THROUGH_TIMEOUT_MS = 8_000;

export function canRunPushSyncForScope(
  scope: ArenaTokenScope | null | undefined
): { allowed: boolean; notice: string | null } {
  if (scope === "write") {
    return { allowed: true, notice: null };
  }
  return {
    allowed: false,
    notice: READ_ONLY_PUSH_SKIP_NOTICE,
  };
}

/**
 * Pure policy helper resolving the `bridgeSyncMode` for a channel pulled from
 * Are.na:
 * - External/followed channels always remain `"pull_mirror"`.
 * - Explicit `"none"` opt-outs on owned channels are strictly preserved.
 * - Owned channels default to `"bidirectional"` (and upgrade from `"pull_mirror"`)
 *   whenever the authenticated token has `"write"` scope.
 */
export function resolveOwnedChannelBridgeSyncMode(params: {
  isExternalChannel: boolean;
  hasWriteScope: boolean;
  existingMode?: BridgeSyncMode | null;
}): BridgeSyncMode {
  if (params.isExternalChannel) {
    return "pull_mirror";
  }
  if (params.existingMode === "none") {
    return "none";
  }
  if (params.hasWriteScope) {
    return "bidirectional";
  }
  return params.existingMode ?? "pull_mirror";
}

/**
 * Upgrades existing owned Are.na mirrored channels from `"pull_mirror"` to
 * `"bidirectional"` when a user connects a `"write"`-scoped token. Strictly
 * preserves explicit `"none"` opt-outs, local-only channels (`arenaChannelId IS NULL`),
 * and external/followed channels (`ownerId !== userId`).
 */
export async function upgradeOwnedPullMirrorChannelsToBidirectional(
  userId: string
): Promise<number> {
  const upgraded = await db
    .update(channels)
    .set({ bridgeSyncMode: "bidirectional" })
    .where(
      and(
        eq(channels.ownerId, userId),
        isNotNull(channels.arenaChannelId),
        eq(channels.bridgeSyncMode, "pull_mirror")
      )
    )
    .returning({ id: channels.id });
  return upgraded.length;
}

/**
 * Pure archive-first guard: NEVER push or re-upload any block or connection that
 * is archived locally, previously pruned online, or waiting on conflict review.
 */
export function isEligibleForPush(record: {
  syncState: SyncState;
  onlinePrunedAt?: Date | string | null;
}): boolean {
  if (record.syncState === "archived_local_only") {
    return false;
  }
  if (record.syncState === "conflict") {
    return false;
  }
  if (record.onlinePrunedAt !== null && record.onlinePrunedAt !== undefined) {
    return false;
  }
  return record.syncState === "pending_push";
}

/**
 * Pure archive-first reconciliation check: returns true when a previously synced
 * local connection was not returned during a full remote channel sweep.
 * Local rows and `/data/media` assets are NEVER deleted — they transition to `archived_local_only`.
 */
export function shouldArchiveMissingConnection(
  conn: {
    syncState: SyncState;
    arenaConnectionId: number | null;
    arenaBlockId: number | null;
  },
  seenRemoteConnectionIds: ReadonlySet<number>,
  seenRemoteBlockIds: ReadonlySet<number>
): boolean {
  if (conn.syncState !== "synced") {
    return false;
  }
  if (conn.arenaConnectionId !== null) {
    return !seenRemoteConnectionIds.has(conn.arenaConnectionId);
  }
  if (conn.arenaBlockId !== null) {
    return !seenRemoteBlockIds.has(conn.arenaBlockId);
  }
  return false;
}

export function extractSyncBaseline(
  snapshot: Record<string, unknown> | null | undefined
): SyncBaselineSnapshot | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const raw = snapshot.syncBaseline;
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  return {
    title: typeof rec.title === "string" ? rec.title : null,
    descriptionMd:
      typeof rec.descriptionMd === "string" ? rec.descriptionMd : null,
    contentMd: typeof rec.contentMd === "string" ? rec.contentMd : null,
    remoteUpdatedAt:
      typeof rec.remoteUpdatedAt === "string" ? rec.remoteUpdatedAt : null,
  };
}

export function extractPendingRemoteConflict(
  snapshot: Record<string, unknown> | null | undefined
): SyncConflictRemoteDraft | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const raw = snapshot.pendingRemoteConflict;
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.detectedAt !== "string") return null;
  return {
    title: typeof rec.title === "string" ? rec.title : null,
    descriptionMd:
      typeof rec.descriptionMd === "string" ? rec.descriptionMd : null,
    contentMd: typeof rec.contentMd === "string" ? rec.contentMd : null,
    remoteUpdatedAt:
      typeof rec.remoteUpdatedAt === "string" ? rec.remoteUpdatedAt : null,
    detectedAt: rec.detectedAt,
  };
}

function normalizeNullableText(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/**
 * Detects a two-way metadata conflict when a local block has unsynced edits
 * (`pending_push`) AND remote Are.na metadata also diverged from the last
 * synchronized baseline (and differs from local edits).
 */
export function detectBlockMetadataConflict(
  localBlock: {
    syncState: SyncState;
    title: string | null;
    descriptionMd: string | null;
    contentMd: string | null;
    arenaSnapshotJson?: Record<string, unknown> | null;
  },
  remote: {
    title: string | null;
    descriptionMd: string | null;
    contentMd: string | null;
    remoteUpdatedAt: string | null;
  }
): boolean {
  if (localBlock.syncState !== "pending_push") {
    return false;
  }

  const localDiffersFromRemote =
    normalizeNullableText(localBlock.title) !==
      normalizeNullableText(remote.title) ||
    normalizeNullableText(localBlock.descriptionMd) !==
      normalizeNullableText(remote.descriptionMd) ||
    normalizeNullableText(localBlock.contentMd) !==
      normalizeNullableText(remote.contentMd);

  if (!localDiffersFromRemote) {
    return false;
  }

  const baseline = extractSyncBaseline(localBlock.arenaSnapshotJson);
  if (!baseline) {
    // If no baseline was captured yet and local has pending edits that differ from remote,
    // treat conservatively as a conflict so user edits are never overwritten silently.
    return true;
  }

  const remoteChangedSinceBaseline =
    normalizeNullableText(remote.title) !==
      normalizeNullableText(baseline.title) ||
    normalizeNullableText(remote.descriptionMd) !==
      normalizeNullableText(baseline.descriptionMd) ||
    normalizeNullableText(remote.contentMd) !==
      normalizeNullableText(baseline.contentMd) ||
    (remote.remoteUpdatedAt !== null &&
      baseline.remoteUpdatedAt !== null &&
      remote.remoteUpdatedAt !== baseline.remoteUpdatedAt);

  return remoteChangedSinceBaseline;
}

/**
 * Pure helper for unit tests and in-memory verification of channel pull reconciliation.
 */
export function reconcilePulledChannelConnections<
  T extends {
    id: string;
    syncState: SyncState;
    arenaConnectionId: number | null;
    arenaBlockId: number | null;
  },
>(
  localConnections: readonly T[],
  seenRemoteConnectionIds: ReadonlySet<number>,
  seenRemoteBlockIds: ReadonlySet<number>
): {
  archivedIds: string[];
  untouchedIds: string[];
  deletedIds: string[];
} {
  const archivedIds: string[] = [];
  const untouchedIds: string[] = [];

  for (const conn of localConnections) {
    if (
      shouldArchiveMissingConnection(
        conn,
        seenRemoteConnectionIds,
        seenRemoteBlockIds
      )
    ) {
      archivedIds.push(conn.id);
    } else {
      untouchedIds.push(conn.id);
    }
  }

  // Archive-first guarantee: pull reconciliation NEVER deletes local records
  return { archivedIds, untouchedIds, deletedIds: [] };
}

async function ensureUniqueChannelSlug(baseSlug: string): Promise<string> {
  const clean = slugifyTitle(baseSlug);
  const existing = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.slug, clean))
    .limit(1);

  if (!existing[0]) return clean;

  for (let i = 2; i <= 50; i++) {
    const candidate = `${clean}-${i}`;
    const taken = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.slug, candidate))
      .limit(1);
    if (!taken[0]) return candidate;
  }

  return `${clean}-${Date.now().toString(36)}`;
}

export async function upsertRemoteAuthor(
  embeddedUser: (RemoteIdentityCandidate & { type?: string | null }) | null | undefined,
  localOwnerUserId: string,
  myArenaUserId?: number | null,
  options?: {
    myArenaSlug?: string | null;
    fallbackExternalUserId?: string | null;
    forceExternal?: boolean;
  }
): Promise<string> {
  const isGroupOwner =
    typeof embeddedUser?.type === "string" &&
    embeddedUser.type.toLowerCase() === "group";

  if (
    !isGroupOwner &&
    !options?.forceExternal &&
    isRemoteIdentityLocalOwner(embeddedUser, {
      myArenaUserId,
      myArenaSlug: options?.myArenaSlug,
    })
  ) {
    return localOwnerUserId;
  }

  // Group IDs on Are.na are in a separate numeric namespace from User IDs;
  // never match or persist a Group's numeric ID in `users.arena_user_id`.
  const remoteId =
    !isGroupOwner &&
    typeof embeddedUser?.id === "number" &&
    Number.isFinite(embeddedUser.id)
      ? embeddedUser.id
      : null;

  if (remoteId !== null) {
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.arenaUserId, remoteId))
      .limit(1);

    if (existing[0]) {
      return existing[0].id;
    }
  }

  const rawHandle =
    embeddedUser?.username?.trim() ||
    embeddedUser?.slug?.trim() ||
    embeddedUser?.name?.trim() ||
    (remoteId !== null
      ? `arena-${remoteId}`
      : isGroupOwner && typeof embeddedUser?.id === "number"
        ? `group-${embeddedUser.id}`
        : "");

  if (!rawHandle) {
    if (
      options?.fallbackExternalUserId &&
      options.fallbackExternalUserId !== localOwnerUserId
    ) {
      return options.fallbackExternalUserId;
    }
    return ensureExternalArenaPlaceholderUser();
  }

  const baseUsername = slugifyTitle(rawHandle);
  const taken = await db
    .select({
      id: users.id,
      isLocalOwner: users.isLocalOwner,
      arenaUserId: users.arenaUserId,
    })
    .from(users)
    .where(eq(users.username, baseUsername))
    .limit(1);

  if (
    taken[0] &&
    !taken[0].isLocalOwner &&
    taken[0].id !== localOwnerUserId &&
    (remoteId === null ||
      taken[0].arenaUserId === null ||
      taken[0].arenaUserId === remoteId)
  ) {
    return taken[0].id;
  }

  const safeUsername = taken[0]
    ? `${baseUsername}-${isGroupOwner ? "group" : "arena"}-${embeddedUser?.id ?? Date.now().toString(36)}`
    : baseUsername;

  const [created] = await db
    .insert(users)
    .values({
      username: safeUsername,
      fullName: embeddedUser?.name || embeddedUser?.slug || null,
      isLocalOwner: false,
      role: "member",
      arenaUserId: remoteId,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });

  if (created) return created.id;

  if (remoteId !== null) {
    const [reloaded] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.arenaUserId, remoteId))
      .limit(1);
    if (reloaded) return reloaded.id;
  }

  const [reloadedByName] = await db
    .select({ id: users.id, isLocalOwner: users.isLocalOwner })
    .from(users)
    .where(eq(users.username, safeUsername))
    .limit(1);

  if (
    reloadedByName &&
    !reloadedByName.isLocalOwner &&
    reloadedByName.id !== localOwnerUserId
  ) {
    return reloadedByName.id;
  }

  if (
    options?.fallbackExternalUserId &&
    options.fallbackExternalUserId !== localOwnerUserId
  ) {
    return options.fallbackExternalUserId;
  }
  return ensureExternalArenaPlaceholderUser();
}

function buildAuthorCacheKey(
  embeddedUser: (RemoteIdentityCandidate & { type?: string | null }) | null | undefined,
  fallbackExternalUserId?: string | null
): string {
  const ownerType =
    typeof embeddedUser?.type === "string" ? embeddedUser.type.toLowerCase() : "";
  const remoteId =
    typeof embeddedUser?.id === "number" && Number.isFinite(embeddedUser.id)
      ? String(embeddedUser.id)
      : "";
  const handle = (
    embeddedUser?.username?.trim() ||
    embeddedUser?.slug?.trim() ||
    embeddedUser?.name?.trim() ||
    ""
  ).toLowerCase();
  return `${ownerType}|${remoteId}|${handle}|${fallbackExternalUserId ?? ""}`;
}

async function upsertRemoteAuthorCached(
  embeddedUser: (RemoteIdentityCandidate & { type?: string | null }) | null | undefined,
  localOwnerUserId: string,
  myArenaUserId: number | null | undefined,
  options: {
    myArenaSlug?: string | null;
    fallbackExternalUserId?: string | null;
    forceExternal?: boolean;
  } | undefined,
  cache?: Map<string, string>
): Promise<string> {
  if (!cache) {
    return upsertRemoteAuthor(
      embeddedUser,
      localOwnerUserId,
      myArenaUserId,
      options
    );
  }
  const key = buildAuthorCacheKey(embeddedUser, options?.fallbackExternalUserId);
  const hit = cache.get(key);
  if (hit) return hit;
  const resolved = await upsertRemoteAuthor(
    embeddedUser,
    localOwnerUserId,
    myArenaUserId,
    options
  );
  cache.set(key, resolved);
  return resolved;
}

async function mirrorAndVerifyMediaUrl(
  url: string,
  options?: { originalFilename?: string; maxBytes?: number; accept?: string }
) {
  const fetched = await ssrfSafeFetch(url, {
    accept: options?.accept ?? "*/*",
    maxBytes: options?.maxBytes ?? MAX_IMAGE_MIRROR_BYTES,
    timeoutMs: 25_000,
  });

  const stored = await storeMediaBuffer(fetched.body, {
    originalFilename: options?.originalFilename,
  });

  // storeMediaBuffer already computes the SHA-256 of the exact written buffer and writes atomically
  return {
    ...stored,
    verifiedSha256: stored.sha256,
  };
}

async function createOrMarkRunRunning(
  userId: string,
  direction: SyncRunDirection,
  syncRunId?: string | null
): Promise<string> {
  if (syncRunId) {
    await db
      .update(syncRuns)
      .set({
        status: "running",
        startedAt: new Date(),
        errorSummary: null,
      })
      .where(and(eq(syncRuns.id, syncRunId), eq(syncRuns.userId, userId)));
    return syncRunId;
  }

  const [created] = await db
    .insert(syncRuns)
    .values({
      userId,
      direction,
      status: "running",
      startedAt: new Date(),
    })
    .returning({ id: syncRuns.id });

  return created.id;
}

async function finalizeSyncRun(
  syncRunId: string,
  updates: {
    status: "completed" | "failed";
    channelsSynced: number;
    blocksPulled: number;
    blocksPushed: number;
    mediaArchived: number;
    errorSummary?: string | null;
  }
): Promise<void> {
  await db
    .update(syncRuns)
    .set({
      status: updates.status,
      channelsSynced: updates.channelsSynced,
      blocksPulled: updates.blocksPulled,
      blocksPushed: updates.blocksPushed,
      mediaArchived: updates.mediaArchived,
      errorSummary: updates.errorSummary ?? null,
      finishedAt: new Date(),
    })
    .where(eq(syncRuns.id, syncRunId));
}

function readRemoteTextValue(
  field: { markdown?: string | null; plain?: string | null } | null | undefined
): string | null {
  const md = typeof field?.markdown === "string" ? field.markdown.trim() : "";
  if (md) return md;
  const plain = typeof field?.plain === "string" ? field.plain.trim() : "";
  return plain || null;
}

function readRemoteEmbedValue(
  block: ArenaBlock
): { html?: string | null; thumbnail_url?: string | null; source_url?: string | null; url?: string | null } | null {
  const raw = (block as unknown as { embed?: unknown }).embed;
  if (!raw || typeof raw !== "object") return null;
  return raw as {
    html?: string | null;
    thumbnail_url?: string | null;
    source_url?: string | null;
    url?: string | null;
  };
}

function extractRemoteBlockMetadata(remoteBlock: ArenaBlock) {
  const rawTypeLower = String(remoteBlock.type ?? "").toLowerCase();
  const title =
    remoteBlock.title ??
    remoteBlock.source?.title ??
    (remoteBlock.type === "Attachment"
      ? (remoteBlock.attachment?.filename ?? null)
      : null);
  const descriptionMd = readRemoteTextValue(remoteBlock.description);
  const contentField = (
    remoteBlock as unknown as {
      content?: { markdown?: string | null; plain?: string | null } | null;
    }
  ).content;
  const contentMd =
    rawTypeLower === "text" ||
    rawTypeLower === "link" ||
    rawTypeLower === "embed" ||
    rawTypeLower === "media"
      ? readRemoteTextValue(contentField)
      : null;

  return {
    title,
    descriptionMd,
    contentMd,
    remoteUpdatedAt: remoteBlock.updated_at ?? null,
  };
}

async function pullSingleRemoteBlock(params: {
  remoteBlock: ArenaBlock;
  localChannelId: string;
  actorUserId: string;
  myArenaUserId?: number | null;
  myArenaSlug?: string | null;
  fallbackExternalAuthorId?: string | null;
  position: number;
  isPinned: boolean;
  arenaConnectionId: number | null;
  connectedAt?: string | Date | null;
  forceFull?: boolean;
  /** Optional batch-prefetched block row from the current 50-item page (undefined = fetch on demand) */
  prefetchedBlock?: typeof blocks.$inferSelect | null;
  /** Optional batch-prefetched connection row for (localChannelId, existing.id) */
  prefetchedConnection?: typeof connections.$inferSelect | null;
  /** Optional per-run author resolution cache */
  authorCache?: Map<string, string>;
}): Promise<{
  localBlockId: string;
  mediaArchived: boolean;
  conflictDetected: boolean;
  skippedUnchanged: boolean;
}> {
  const {
    remoteBlock,
    localChannelId,
    actorUserId,
    myArenaUserId,
    myArenaSlug,
    fallbackExternalAuthorId,
  } = params;
  const mappedType = mapArenaBlockType(remoteBlock.type);
  const remoteMeta = extractRemoteBlockMetadata(remoteBlock);
  const authorId = await upsertRemoteAuthorCached(
    remoteBlock.user,
    actorUserId,
    myArenaUserId,
    {
      myArenaSlug,
      fallbackExternalUserId: fallbackExternalAuthorId,
    },
    params.authorCache
  );
  const remoteConnector = remoteBlock.connection?.connected_by ?? null;
  const connectedById =
    remoteConnector || fallbackExternalAuthorId
      ? await upsertRemoteAuthorCached(
          remoteConnector,
          actorUserId,
          myArenaUserId,
          {
            myArenaSlug,
            fallbackExternalUserId: fallbackExternalAuthorId,
          },
          params.authorCache
        )
      : actorUserId;

  const existing =
    params.prefetchedBlock !== undefined
      ? params.prefetchedBlock
      : (
          await db
            .select()
            .from(blocks)
            .where(eq(blocks.arenaBlockId, remoteBlock.id))
            .limit(1)
        )[0] ?? null;

  let localFilePath = existing?.localFilePath ?? null;
  let thumbFilePath = existing?.thumbFilePath ?? null;
  let blurDataUrl = existing?.blurDataUrl ?? null;
  let mimeType = existing?.mimeType ?? null;
  let fileSizeBytes = existing?.fileSizeBytes ?? null;
  let width = existing?.width ?? null;
  let height = existing?.height ?? null;
  let verifiedSha256 = existing?.localVerifiedSha256 ?? null;
  let mediaArchived = false;

  // Compute fast-path eligibility BEFORE full-file SHA-256 hashing so unchanged
  // blocks only perform a lightweight fs.stat check instead of reading megabytes from disk.
  const existingSnapshot =
    existing?.arenaSnapshotJson && typeof existing.arenaSnapshotJson === "object"
      ? (existing.arenaSnapshotJson as Record<string, unknown>)
      : null;
  const existingBaseline =
    existingSnapshot?.syncBaseline &&
    typeof existingSnapshot.syncBaseline === "object"
      ? (existingSnapshot.syncBaseline as Record<string, unknown>)
      : null;
  const localSnapshotUpdatedAt =
    (typeof existingBaseline?.remoteUpdatedAt === "string"
      ? existingBaseline.remoteUpdatedAt
      : null) ??
    (typeof existingSnapshot?.updated_at === "string"
      ? existingSnapshot.updated_at
      : null);
  const needsOwnerRepair =
    Boolean(existing) &&
    existing!.authorId === actorUserId &&
    authorId !== actorUserId;

  const existingRepairVersion =
    typeof existingSnapshot?.blockRepairVersion === "number"
      ? existingSnapshot.blockRepairVersion
      : 0;
  const needsMediaRepair =
    Boolean(existing) &&
    (existing!.type !== mappedType ||
      (existingRepairVersion < BLOCK_REPAIR_VERSION &&
        (mappedType === "Link" ||
          mappedType === "Media" ||
          mappedType === "Image" ||
          mappedType === "Attachment" ||
          existing!.type === "Text")) ||
      ((mappedType === "Image" || mappedType === "Attachment") &&
        !existing!.localFilePath));

  const fastPathMetadataCandidate =
    Boolean(existing) &&
    existing!.syncState === "synced" &&
    isBlockSyncUpToDate({
      remoteUpdatedAt: remoteMeta.remoteUpdatedAt,
      localSnapshotUpdatedAt,
      blockType: mappedType,
      hasVerifiedLocalMedia: Boolean(localFilePath && verifiedSha256),
      forceRefresh: params.forceFull,
      needsOwnerRepair,
      needsMediaRepair,
    });

  if (localFilePath) {
    if (fastPathMetadataCandidate && !params.forceFull && verifiedSha256) {
      // Steady-state unchanged block: lightweight stat check (0 full-file reads)
      const existsOnDisk = await mediaFileExistsAndNonEmpty(localFilePath);
      if (!existsOnDisk) {
        localFilePath = null;
        verifiedSha256 = null;
      }
    } else {
      // Force-full, missing digest, or updated block: streaming SHA-256 verify
      const existingDiskHash = await verifyMediaFileSha256(localFilePath);
      if (existingDiskHash) {
        verifiedSha256 = existingDiskHash;
      } else {
        localFilePath = null;
        verifiedSha256 = null;
      }
    }
  }

  const nowForFastPath = new Date();
  const parsedRemoteConnAt = parseArenaTimestamp(
    params.connectedAt ?? remoteBlock.connection?.connected_at ?? null
  );
  const canonicalFastConnAt = resolveCanonicalConnectionTime({
    remoteConnectedAt: parsedRemoteConnAt,
    remoteBlockCreatedAt: remoteBlock.created_at ?? existing?.createdAt ?? null,
    remoteBlockUpdatedAt: remoteBlock.updated_at ?? existing?.updatedAt ?? null,
    fallbackNow: nowForFastPath,
  });

  if (
    existing &&
    existing.syncState === "synced" &&
    isBlockSyncUpToDate({
      remoteUpdatedAt: remoteMeta.remoteUpdatedAt,
      localSnapshotUpdatedAt,
      blockType: mappedType,
      hasVerifiedLocalMedia: Boolean(localFilePath && verifiedSha256),
      forceRefresh: params.forceFull,
      needsOwnerRepair,
      needsMediaRepair,
    })
  ) {
    // Quietly repair block timestamps on synced fast-path without re-downloading media
    const fastCanonicalBlockTimes = resolveCanonicalBlockTimestamps({
      remoteCreatedAt: remoteBlock.created_at,
      remoteUpdatedAt: remoteBlock.updated_at,
      existingCreatedAt: existing.createdAt,
      existingUpdatedAt: existing.updatedAt,
      fallbackNow: nowForFastPath,
    });
    const shouldUpdateFastTimestamps =
      Math.abs(
        existing.createdAt.getTime() - fastCanonicalBlockTimes.createdAt.getTime()
      ) > 1000 ||
      Math.abs(
        existing.updatedAt.getTime() - fastCanonicalBlockTimes.updatedAt.getTime()
      ) > 1000;
    if (!blurDataUrl && (thumbFilePath || localFilePath)) {
      blurDataUrl =
        (await generateBlurDataUrlFromMediaPath(thumbFilePath)) ??
        (await generateBlurDataUrlFromMediaPath(localFilePath));
    }
    if (shouldUpdateFastTimestamps || (blurDataUrl && !existing.blurDataUrl)) {
      await db
        .update(blocks)
        .set({
          ...(shouldUpdateFastTimestamps
            ? {
                createdAt: fastCanonicalBlockTimes.createdAt,
                updatedAt: fastCanonicalBlockTimes.updatedAt,
              }
            : {}),
          ...(blurDataUrl && !existing.blurDataUrl ? { blurDataUrl } : {}),
        })
        .where(eq(blocks.id, existing.id));
    }

    const existingConn =
      params.prefetchedConnection !== undefined
        ? params.prefetchedConnection
        : (
            await db
              .select()
              .from(connections)
              .where(
                and(
                  eq(connections.channelId, localChannelId),
                  eq(connections.blockId, existing.id)
                )
              )
              .limit(1)
          )[0] ?? null;

    if (existingConn) {
      const preserveLocalOrder = existingConn.syncState === "pending_push";
      const needsConnectorRepair = existingConn.connectedById !== connectedById;
      const needsConnTimestampRepair = Boolean(
        parsedRemoteConnAt &&
          Math.abs(
            existingConn.connectedAt.getTime() - parsedRemoteConnAt.getTime()
          ) > 1000
      );
      if (
        !preserveLocalOrder &&
        (existingConn.position !== params.position ||
          existingConn.isPinned !== params.isPinned ||
          existingConn.syncState !== "synced" ||
          needsConnectorRepair ||
          needsConnTimestampRepair ||
          (params.arenaConnectionId !== null &&
            existingConn.arenaConnectionId !== params.arenaConnectionId) ||
          (verifiedSha256 && existingConn.localVerifiedSha256 !== verifiedSha256))
      ) {
        await db
          .update(connections)
          .set({
            connectedById,
            position: params.position,
            isPinned: params.isPinned,
            syncState: "synced",
            ...(parsedRemoteConnAt ? { connectedAt: parsedRemoteConnAt } : {}),
            ...(params.arenaConnectionId !== null
              ? { arenaConnectionId: params.arenaConnectionId }
              : {}),
            ...(verifiedSha256 ? { localVerifiedSha256: verifiedSha256 } : {}),
          })
          .where(eq(connections.id, existingConn.id));
      }
    } else {
      await db
        .insert(connections)
        .values({
          channelId: localChannelId,
          blockId: existing.id,
          connectedById,
          position: params.position,
          isPinned: params.isPinned,
          arenaConnectionId: params.arenaConnectionId,
          syncState: "synced",
          localVerifiedSha256: verifiedSha256,
          connectedAt: canonicalFastConnAt,
          localAddedAt: nowForFastPath,
        })
        .onConflictDoNothing();
    }

    return {
      localBlockId: existing.id,
      mediaArchived: false,
      conflictDetected: false,
      skippedUnchanged: true,
    };
  }

  if (!localFilePath) {
    if (remoteBlock.type === "Image") {
      const imgContentType =
        (remoteBlock.image as { content_type?: string | null } | null)
          ?.content_type ?? null;
      const isGif = Boolean(
        imgContentType?.toLowerCase().includes("image/gif") ||
          /\.gif(?:$|\?|#)/i.test(remoteBlock.image?.filename ?? "") ||
          /\.gif(?:$|\?|#)/i.test(remoteBlock.image?.src ?? "")
      );
      const imageCandidates = Array.from(
        new Set(
          [
            remoteBlock.image?.src,
            remoteBlock.image?.large?.src,
            remoteBlock.image?.medium?.src,
            remoteBlock.image?.small?.src,
          ].filter((u): u is string => typeof u === "string" && isSafeHttpUrl(u))
        )
      );
      for (const candidateUrl of imageCandidates) {
        try {
          const stored = await mirrorAndVerifyMediaUrl(candidateUrl, {
            originalFilename: remoteBlock.image?.filename ?? undefined,
            maxBytes: MAX_IMAGE_MIRROR_BYTES,
            accept: "image/*,*/*;q=0.8",
          });
          localFilePath = stored.localFilePath;
          thumbFilePath = stored.thumbFilePath;
          blurDataUrl = stored.blurDataUrl ?? blurDataUrl;
          mimeType = stored.mimeType;
          fileSizeBytes = stored.fileSizeBytes;
          width = stored.width ?? remoteBlock.image?.width ?? null;
          height = stored.height ?? remoteBlock.image?.height ?? null;
          verifiedSha256 = stored.verifiedSha256;
          mediaArchived = true;
          break;
        } catch {
          // Try next resolution candidate
        }
      }
      if (!localFilePath && imageCandidates[0]) {
        // Keep safe remote CDN fallback so the block renders media instead of plaintext
        localFilePath = imageCandidates[0];
        thumbFilePath = isGif
          ? null
          : (remoteBlock.image?.medium?.src ??
            remoteBlock.image?.small?.src ??
            null);
        mimeType = imgContentType ?? mimeType;
        width = width ?? remoteBlock.image?.width ?? null;
        height = height ?? remoteBlock.image?.height ?? null;
      }
    } else if (remoteBlock.type === "Attachment") {
      const attachmentUrl = remoteBlock.attachment?.url;
      if (attachmentUrl) {
        try {
          const stored = await mirrorAndVerifyMediaUrl(attachmentUrl, {
            originalFilename: remoteBlock.attachment?.filename ?? undefined,
            maxBytes: MAX_ATTACHMENT_MIRROR_BYTES,
          });
          localFilePath = stored.localFilePath;
          thumbFilePath = stored.thumbFilePath;
          blurDataUrl = stored.blurDataUrl ?? blurDataUrl;
          mimeType = stored.mimeType;
          fileSizeBytes = stored.fileSizeBytes;
          width = stored.width;
          height = stored.height;
          verifiedSha256 = stored.verifiedSha256;
          mediaArchived = true;
        } catch {
          // Preserve safe remote attachment URL + metadata without overwriting with a thumbnail JPEG
          if (isSafeHttpUrl(attachmentUrl)) {
            localFilePath = attachmentUrl;
          }
          mimeType = remoteBlock.attachment?.content_type ?? mimeType;
          fileSizeBytes = remoteBlock.attachment?.file_size ?? fileSizeBytes;
        }
      }
      if (!thumbFilePath) {
        const previewCandidates = Array.from(
          new Set(
            [
              remoteBlock.image?.large?.src,
              remoteBlock.image?.medium?.src,
              remoteBlock.image?.small?.src,
              remoteBlock.image?.src,
            ].filter(
              (u): u is string => typeof u === "string" && isSafeHttpUrl(u)
            )
          )
        );
        for (const previewUrl of previewCandidates) {
          try {
            const previewStored = await mirrorAndVerifyMediaUrl(previewUrl, {
              maxBytes: MAX_IMAGE_MIRROR_BYTES,
              accept: "image/*,*/*;q=0.8",
            });
            thumbFilePath =
              previewStored.thumbFilePath ?? previewStored.localFilePath;
            blurDataUrl = previewStored.blurDataUrl ?? blurDataUrl;
            width = width ?? previewStored.width;
            height = height ?? previewStored.height;
            break;
          } catch {
            // Try next preview candidate
          }
        }
        if (!thumbFilePath && previewCandidates[0]) {
          thumbFilePath = previewCandidates[0];
        }
      }
    } else if (
      remoteBlock.type === "Link" ||
      remoteBlock.type === "Embed" ||
      String(remoteBlock.type ?? "").toLowerCase() === "media"
    ) {
      const remoteEmbed = readRemoteEmbedValue(remoteBlock);
      const remoteImg = (
        remoteBlock as unknown as {
          image?: {
            src?: string | null;
            large?: { src?: string | null } | null;
            medium?: { src?: string | null } | null;
            small?: { src?: string | null } | null;
          } | null;
        }
      ).image;
      const previewCandidates = Array.from(
        new Set(
          [
            remoteImg?.large?.src,
            remoteImg?.medium?.src,
            remoteImg?.src,
            remoteImg?.small?.src,
            remoteEmbed?.thumbnail_url,
          ].filter((u): u is string => typeof u === "string" && isSafeHttpUrl(u))
        )
      );
      for (const previewUrl of previewCandidates) {
        try {
          const stored = await mirrorAndVerifyMediaUrl(previewUrl, {
            maxBytes: MAX_IMAGE_MIRROR_BYTES,
            accept: "image/*,*/*;q=0.8",
          });
          localFilePath = stored.localFilePath;
          thumbFilePath = stored.thumbFilePath;
          blurDataUrl = stored.blurDataUrl ?? blurDataUrl;
          mimeType = stored.mimeType;
          fileSizeBytes = stored.fileSizeBytes;
          width = stored.width;
          height = stored.height;
          verifiedSha256 = stored.verifiedSha256;
          mediaArchived = true;
          break;
        } catch {
          // Try next preview candidate
        }
      }
      if (!localFilePath && !thumbFilePath && previewCandidates[0]) {
        thumbFilePath = previewCandidates[0];
      }
    }
  }

  // Backfill missing blurDataUrl locally from existing disk files (zero network)
  if (!blurDataUrl && (thumbFilePath || localFilePath)) {
    blurDataUrl =
      (await generateBlurDataUrlFromMediaPath(thumbFilePath)) ??
      (await generateBlurDataUrlFromMediaPath(localFilePath));
  }

  // Clear static .webp thumbnails on animated GIFs so they animate directly
  if (
    (mimeType?.toLowerCase() === "image/gif" ||
      /\.gif(?:$|\?|#)/i.test(localFilePath ?? "")) &&
    thumbFilePath &&
    /\.webp(?:$|\?|#)/i.test(thumbFilePath)
  ) {
    thumbFilePath = null;
  }

  const remoteEmbed = readRemoteEmbedValue(remoteBlock);
  const altText =
    remoteBlock.type !== "Text" && "image" in remoteBlock
      ? (remoteBlock.image?.alt_text ?? existing?.altText ?? null)
      : (existing?.altText ?? null);
  const rawEmbedHtml = remoteEmbed?.html
    ? sanitizeEmbedHtml(remoteEmbed.html, remoteMeta.title ?? "Embedded media")
    : (existing?.embedHtml ?? null);
  const rawSourceUrl =
    remoteBlock.source?.url ??
    remoteEmbed?.source_url ??
    remoteEmbed?.url ??
    existing?.sourceUrl ??
    null;

  const classified = inferCanonicalBlockClassification({
    type: mappedType,
    rawArenaType: String(remoteBlock.type ?? ""),
    title: remoteMeta.title ?? existing?.title ?? null,
    sourceUrl: rawSourceUrl,
    embedHtml: rawEmbedHtml,
    mimeType,
    localFilePath,
    thumbFilePath,
    contentMd: remoteMeta.contentMd ?? existing?.contentMd ?? null,
    descriptionMd: remoteMeta.descriptionMd ?? existing?.descriptionMd ?? null,
  });

  const finalMappedType = classified.type;
  const embedHtml = classified.embedHtml;
  const sourceUrl = classified.sourceUrl;

  const arenaSourceUrl = buildArenaBlockUrl(remoteBlock.id);
  const now = new Date();
  const canonicalBlockTimes = resolveCanonicalBlockTimestamps({
    remoteCreatedAt: remoteBlock.created_at,
    remoteUpdatedAt: remoteBlock.updated_at,
    existingCreatedAt: existing?.createdAt ?? null,
    existingUpdatedAt: existing?.updatedAt ?? null,
    fallbackNow: now,
  });
  const parsedRemoteCreatedAt = parseArenaTimestamp(remoteBlock.created_at);
  const snapshotImage =
    remoteBlock.type !== "Text" && "image" in remoteBlock && remoteBlock.image
      ? {
          src: remoteBlock.image.src ?? null,
          content_type:
            (remoteBlock.image as { content_type?: string | null }).content_type ??
            null,
          filename: remoteBlock.image.filename ?? null,
          width: remoteBlock.image.width ?? null,
          height: remoteBlock.image.height ?? null,
          large: remoteBlock.image.large?.src
            ? { src: remoteBlock.image.large.src }
            : null,
          medium: remoteBlock.image.medium?.src
            ? { src: remoteBlock.image.medium.src }
            : null,
          small: remoteBlock.image.small?.src
            ? { src: remoteBlock.image.small.src }
            : null,
          square: remoteBlock.image.square?.src
            ? { src: remoteBlock.image.square.src }
            : null,
        }
      : null;
  const snapshotAttachment =
    remoteBlock.type === "Attachment" && remoteBlock.attachment
      ? {
          url: remoteBlock.attachment.url ?? null,
          filename: remoteBlock.attachment.filename ?? null,
          content_type: remoteBlock.attachment.content_type ?? null,
          file_size: remoteBlock.attachment.file_size ?? null,
        }
      : null;
  const baseSnapshot: Record<string, unknown> = {
    ...(existing?.arenaSnapshotJson ?? {}),
    id: remoteBlock.id,
    type: remoteBlock.type,
    state: remoteBlock.state,
    visibility: remoteBlock.visibility,
    created_at: remoteBlock.created_at ?? null,
    updated_at: remoteBlock.updated_at ?? null,
    source: remoteBlock.source ?? null,
    image: snapshotImage,
    attachment: snapshotAttachment,
    embed: remoteEmbed,
    blockRepairVersion: BLOCK_REPAIR_VERSION,
    user: remoteBlock.user
      ? {
          id: remoteBlock.user.id,
          name: remoteBlock.user.name,
          slug: remoteBlock.user.slug,
        }
      : null,
    lastPulledAt: now.toISOString(),
  };

  let localBlockId: string;
  let conflictDetected = false;

  if (existing) {
    const isConflict = detectBlockMetadataConflict(existing, remoteMeta);
    if (isConflict) {
      conflictDetected = true;
      const remoteConflict: SyncConflictRemoteDraft = {
        title: remoteMeta.title,
        descriptionMd: remoteMeta.descriptionMd,
        contentMd: remoteMeta.contentMd,
        remoteUpdatedAt: remoteMeta.remoteUpdatedAt,
        detectedAt: now.toISOString(),
      };
      const [updated] = await db
        .update(blocks)
        .set({
          localFilePath,
          thumbFilePath,
          blurDataUrl,
          mimeType,
          fileSizeBytes,
          width,
          height,
          localVerifiedSha256: verifiedSha256,
          arenaSourceUrl,
          arenaSnapshotJson: {
            ...baseSnapshot,
            pendingRemoteConflict: remoteConflict,
          },
          syncState: "conflict",
          updatedAt: now,
        })
        .where(eq(blocks.id, existing.id))
        .returning({ id: blocks.id });
      localBlockId = updated.id;
    } else if (existing.syncState === "conflict") {
      // Already in conflict — refresh pendingRemoteConflict without clobbering local edits
      const remoteConflict: SyncConflictRemoteDraft = {
        title: remoteMeta.title,
        descriptionMd: remoteMeta.descriptionMd,
        contentMd: remoteMeta.contentMd,
        remoteUpdatedAt: remoteMeta.remoteUpdatedAt,
        detectedAt: now.toISOString(),
      };
      const [updated] = await db
        .update(blocks)
        .set({
          localFilePath,
          thumbFilePath,
          blurDataUrl,
          localVerifiedSha256: verifiedSha256,
          arenaSnapshotJson: {
            ...baseSnapshot,
            pendingRemoteConflict: remoteConflict,
          },
        })
        .where(eq(blocks.id, existing.id))
        .returning({ id: blocks.id });
      localBlockId = updated.id;
    } else if (existing.syncState === "pending_push") {
      // Local edits pending and remote hasn't diverged — keep pending_push and update media hash only
      const [updated] = await db
        .update(blocks)
        .set({
          localFilePath,
          thumbFilePath,
          blurDataUrl,
          localVerifiedSha256: verifiedSha256,
          arenaSourceUrl,
          arenaSnapshotJson: baseSnapshot,
        })
        .where(eq(blocks.id, existing.id))
        .returning({ id: blocks.id });
      localBlockId = updated.id;
    } else {
      // Clean pull update
      const cleanSnapshot = { ...baseSnapshot };
      delete cleanSnapshot.pendingRemoteConflict;
      cleanSnapshot.syncBaseline = {
        title: remoteMeta.title,
        descriptionMd: remoteMeta.descriptionMd,
        contentMd: remoteMeta.contentMd,
        remoteUpdatedAt: remoteMeta.remoteUpdatedAt,
      } satisfies SyncBaselineSnapshot;

      const [updated] = await db
        .update(blocks)
        .set({
          ...(existing.authorId === actorUserId && authorId !== actorUserId
            ? { authorId }
            : {}),
          type: finalMappedType,
          title: remoteMeta.title ?? existing.title,
          descriptionMd: classified.descriptionMd ?? existing.descriptionMd,
          contentMd: classified.contentMd ?? existing.contentMd,
          sourceUrl,
          embedHtml,
          altText,
          localFilePath,
          thumbFilePath,
          blurDataUrl,
          mimeType,
          fileSizeBytes,
          width,
          height,
          localVerifiedSha256: verifiedSha256,
          arenaSourceUrl,
          arenaSnapshotJson: cleanSnapshot,
          syncState: "synced",
          ...(parsedRemoteCreatedAt
            ? { createdAt: canonicalBlockTimes.createdAt }
            : {}),
          updatedAt: canonicalBlockTimes.updatedAt,
        })
        .where(eq(blocks.id, existing.id))
        .returning({ id: blocks.id });
      localBlockId = updated.id;
    }
  } else {
    const initialSnapshot: Record<string, unknown> = {
      ...baseSnapshot,
      syncBaseline: {
        title: remoteMeta.title,
        descriptionMd: remoteMeta.descriptionMd,
        contentMd: remoteMeta.contentMd,
        remoteUpdatedAt: remoteMeta.remoteUpdatedAt,
      } satisfies SyncBaselineSnapshot,
    };

    const [inserted] = await db
      .insert(blocks)
      .values({
        authorId,
        type: finalMappedType,
        origin: "arena_bridged",
        title: remoteMeta.title,
        descriptionMd: classified.descriptionMd,
        contentMd: classified.contentMd,
        sourceUrl,
        embedHtml,
        altText,
        localFilePath,
        thumbFilePath,
        blurDataUrl,
        mimeType,
        fileSizeBytes,
        width,
        height,
        arenaBlockId: remoteBlock.id,
        arenaSourceUrl,
        arenaSnapshotJson: initialSnapshot,
        syncState: "synced",
        localVerifiedSha256: verifiedSha256,
        localAddedAt: now,
        createdAt: canonicalBlockTimes.createdAt,
        updatedAt: canonicalBlockTimes.updatedAt,
      })
      .returning({ id: blocks.id });
    localBlockId = inserted.id;
  }

  // Upsert connection in this channel with syncState = 'synced' (unless pending_push locally)
  const existingConn =
    existing && params.prefetchedConnection !== undefined
      ? params.prefetchedConnection
      : (
          await db
            .select()
            .from(connections)
            .where(
              and(
                eq(connections.channelId, localChannelId),
                eq(connections.blockId, localBlockId)
              )
            )
            .limit(1)
        )[0] ?? null;

  const canonicalConnAt = resolveCanonicalConnectionTime({
    remoteConnectedAt: parsedRemoteConnAt,
    remoteBlockCreatedAt: remoteBlock.created_at,
    remoteBlockUpdatedAt: remoteBlock.updated_at,
    existingConnectedAt: existingConn?.connectedAt ?? null,
    fallbackNow: now,
  });

  if (existingConn) {
    const preserveLocalOrder = existingConn.syncState === "pending_push";
    await db
      .update(connections)
      .set({
        ...(preserveLocalOrder
          ? {}
          : {
              connectedById,
              position: params.position,
              isPinned: params.isPinned,
              syncState: "synced",
              ...(parsedRemoteConnAt ? { connectedAt: parsedRemoteConnAt } : {}),
            }),
        ...(params.arenaConnectionId !== null
          ? { arenaConnectionId: params.arenaConnectionId }
          : {}),
        ...(verifiedSha256 ? { localVerifiedSha256: verifiedSha256 } : {}),
      })
      .where(eq(connections.id, existingConn.id));
  } else {
    await db
      .insert(connections)
      .values({
        channelId: localChannelId,
        blockId: localBlockId,
        connectedById,
        position: params.position,
        isPinned: params.isPinned,
        arenaConnectionId: params.arenaConnectionId,
        syncState: "synced",
        localVerifiedSha256: verifiedSha256,
        connectedAt: canonicalConnAt,
        localAddedAt: now,
      })
      .onConflictDoNothing();
  }

  return {
    localBlockId,
    mediaArchived,
    conflictDetected,
    skippedUnchanged: false,
  };
}

/**
 * Checks if the user currently has a live (`queued` or `running`) sync run.
 * Automatically marks abandoned runs older than `ACTIVE_SYNC_STALE_TTL_MS`
 * as failed so a crashed worker never wedges future syncs.
 */
export async function findActiveSyncRunForUser(
  userId: string
): Promise<typeof syncRuns.$inferSelect | null> {
  const activeRows = await db
    .select()
    .from(syncRuns)
    .where(
      and(
        eq(syncRuns.userId, userId),
        inArray(syncRuns.status, ["queued", "running"])
      )
    )
    .orderBy(desc(syncRuns.startedAt))
    .limit(5);

  const now = new Date();
  let freshActive: typeof syncRuns.$inferSelect | null = null;
  const staleIds: string[] = [];

  for (const row of activeRows) {
    if (!freshActive && isActiveSyncRunFresh(row.startedAt, now)) {
      freshActive = row;
    } else if (!isActiveSyncRunFresh(row.startedAt, now)) {
      staleIds.push(row.id);
    }
  }

  if (staleIds.length > 0) {
    await db
      .update(syncRuns)
      .set({
        status: "failed",
        errorSummary: "Marked stale after worker inactivity timeout.",
        finishedAt: now,
      })
      .where(inArray(syncRuns.id, staleIds));
  }

  return freshActive;
}

/**
 * Pulls a connected user's Are.na account into their local PostgreSQL + `/data/media` vault.
 * - Defaults newly discovered Are.na channels to `pull_mirror`.
 * - Downloads and SHA-256 verifies all Image/Attachment media into `/data/media`.
 * - NEVER deletes local blocks, connections, or media when remote items disappear:
 *   transitions missing connections to `sync_state = 'archived_local_only'`.
 */
export async function runUserPullSync(params: {
  userId: string;
  syncRunId?: string | null;
  forceFull?: boolean;
  bypassCache?: boolean;
  skipLifecycleFinalize?: boolean;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
  /** Optional dependency injection for tests */
  clientOverride?: ArenaV3Client;
}): Promise<PullSyncResult> {
  const manageRunLifecycle = !params.skipLifecycleFinalize;
  const syncRunId = await createOrMarkRunRunning(
    params.userId,
    "pull",
    params.syncRunId
  );

  let channelsSynced = 0;
  let channelsSkippedUnchanged = 0;
  let blocksPulled = 0;
  let mediaArchived = 0;
  let connectionsArchived = 0;
  let conflictsDetected = 0;

  try {
    const [cred] = await db
      .select()
      .from(arenaCredentials)
      .where(eq(arenaCredentials.userId, params.userId))
      .limit(1);

    if (!cred && !params.clientOverride) {
      throw new Error(
        "Connect an Are.na account in /setup before running pull sync."
      );
    }

    const hasWriteScope = canRunPushSyncForScope(cred?.scope).allowed;
    const resolved = await resolveArenaTokenForUser(params.userId);
    const client =
      params.clientOverride ??
      createArenaV3Client({
        resolved,
        bypassCache: params.bypassCache ?? true,
      });

    let arenaUsername = cred?.arenaUsername?.trim() || resolved.arenaUsername;
    let arenaFullName: string | null = null;
    let arenaAvatarUrl: string | null = null;
    let arenaBio: string | null = null;
    let myArenaUserId: number | null =
      cred?.arenaUserId ?? resolved.arenaUserId ?? null;

    if (!params.clientOverride) {
      try {
        const me = await client.me.get();
        arenaUsername = me.slug || arenaUsername;
        arenaFullName = typeof me.name === "string" ? me.name : null;
        arenaAvatarUrl = extractArenaAvatarUrl(
          (me as unknown as { avatar?: unknown }).avatar
        );
        arenaBio = extractArenaBio((me as unknown as { bio?: unknown }).bio);
        myArenaUserId = me.id ?? myArenaUserId;
        if (cred) {
          await db
            .update(arenaCredentials)
            .set({
              arenaUsername: me.slug,
              arenaUserId: me.id,
              lastVerifiedAt: new Date(),
            })
            .where(eq(arenaCredentials.userId, params.userId));
        }
      } catch (meErr) {
        if (!arenaUsername || myArenaUserId === null) {
          throw meErr;
        }
      }
    } else if (!arenaUsername || myArenaUserId === null) {
      const me = await client.me.get();
      arenaUsername = arenaUsername || me.slug;
      arenaFullName = typeof me.name === "string" ? me.name : null;
      arenaAvatarUrl = extractArenaAvatarUrl(
        (me as unknown as { avatar?: unknown }).avatar
      );
      arenaBio = extractArenaBio((me as unknown as { bio?: unknown }).bio);
      myArenaUserId = myArenaUserId ?? me.id;
    }

    if (arenaUsername && !params.clientOverride) {
      await syncLocalUserWithArenaIdentity({
        userId: params.userId,
        arenaUserId: myArenaUserId,
        arenaUsername,
        arenaFullName,
        arenaAvatarUrl,
        arenaBio,
      });

      const lastSocialMs = lastSocialSyncByUser.get(params.userId) ?? 0;
      const nowMs = Date.now();
      if (params.forceFull || nowMs - lastSocialMs >= SOCIAL_GRAPH_SYNC_INTERVAL_MS) {
        lastSocialSyncByUser.set(params.userId, nowMs);
        try {
          await syncArenaSocialGraph({
            userId: params.userId,
            client,
            targetRef: arenaUsername,
            targetArenaUsername: arenaUsername,
            maxPagesPerRelation: 6,
          });
        } catch {
          // Non-fatal: social graph refresh must never block channel/block archiving
        }
      }
    }

    if (!arenaUsername) {
      throw new Error(
        "Could not resolve your Are.na username. Reconnect your Are.na token in /setup."
      );
    }

    await params.onProgress?.({
      phase: "listing-channels",
      processed: 0,
      total: 0,
      percent: 5,
      message: `Listing Are.na channels for @${arenaUsername}…`,
    });

    const discovered = await discoverArenaUserProfileChannels<ArenaChannel>(
      client,
      arenaUsername,
      {
        per: DEFAULT_INTERACTIVE_PER,
        maxUserPages: 100,
        maxSearchPages: 15,
        maxGroups: 25,
        maxGroupPages: 5,
        pageDelayMs: PULL_PAGE_PACING_MS,
      }
    );
    const remoteChannels: ArenaChannel[] = [...discovered.channels];
    const seenRemoteChannelIds = new Set<number>(discovered.profileChannelIds);
    const profileRemoteChannelIds = discovered.profileChannelIds;

    // Load user-dismissed external followed channels so Autopilot skips them
    // until the user explicitly re-mirrors them.
    const dismissedFollowedRows = await db
      .select({ arenaChannelId: dismissedFollowedChannels.arenaChannelId })
      .from(dismissedFollowedChannels)
      .where(eq(dismissedFollowedChannels.userId, params.userId));
    const dismissedFollowedChannelIds = new Set<number>(
      dismissedFollowedRows.map((row) => row.arenaChannelId)
    );

    // Also include up to 6 recently updated followed channels owned by other Are.na users
    // (strictly on-demand, AUP-compliant, mirrored read-only under their remote creators)
    try {
      const followingRes = await client.users.following(arenaUsername, {
        per: 20,
      });
      const followedOtherChannels = (followingRes.data ?? [])
        .filter((item): item is ArenaChannel => {
          if (!item || typeof item !== "object") return false;
          const rec = item as unknown as Record<string, unknown>;
          if (rec.type !== "Channel" && rec.base_type !== "Channel") return false;
          if (dismissedFollowedChannelIds.has(item.id)) return false;
          const owner = (rec.owner ?? rec.user) as
            | { id?: number; slug?: string; type?: string }
            | undefined;
          const isGroupOwner =
            typeof owner?.type === "string" &&
            owner.type.toLowerCase() === "group";
          if (!isGroupOwner && myArenaUserId !== null && owner?.id === myArenaUserId) {
            return false;
          }
          if (
            !isGroupOwner &&
            arenaUsername &&
            owner?.slug &&
            owner.slug.toLowerCase() === arenaUsername.toLowerCase()
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) =>
          (b.updated_at || "").localeCompare(a.updated_at || "")
        )
        .slice(0, 6);

      for (const followed of followedOtherChannels) {
        if (!seenRemoteChannelIds.has(followed.id)) {
          seenRemoteChannelIds.add(followed.id);
          remoteChannels.push(followed);
        }
      }
    } catch {
      // Non-fatal: followed channel discovery is opportunistic
    }

    const totalChannels = Math.max(remoteChannels.length, 1);
    const authorCache = new Map<string, string>();

    for (let idx = 0; idx < remoteChannels.length; idx++) {
      const remoteChannel = remoteChannels[idx];
      const remoteChannelRec = remoteChannel as unknown as {
        owner?: { id?: number; type?: string; name?: string; slug?: string; username?: string | null };
        user?: { id?: number; type?: string; name?: string; slug?: string; username?: string | null };
      };
      const embeddedOwner = remoteChannelRec.owner ?? remoteChannelRec.user ?? null;
      const channelOwnerId = await upsertRemoteAuthorCached(
        embeddedOwner,
        params.userId,
        myArenaUserId,
        { myArenaSlug: arenaUsername },
        authorCache
      );
      const isExternalChannel = channelOwnerId !== params.userId;
      if (isExternalChannel && (await shouldSkipNonOwnedMediaMirror())) {
        channelsSkippedUnchanged += 1;
        continue;
      }

      const [existingChannel] = await db
        .select()
        .from(channels)
        .where(eq(channels.arenaChannelId, remoteChannel.id))
        .limit(1);

      // Skip dismissed external channels that were intentionally removed locally
      if (
        isExternalChannel &&
        !existingChannel &&
        dismissedFollowedChannelIds.has(remoteChannel.id)
      ) {
        channelsSkippedUnchanged += 1;
        continue;
      }

      // Respect explicit opt-out ('none') on an existing local channel, while still
      // ensuring profile collaborator visibility metadata stays accurate.
      if (existingChannel && existingChannel.bridgeSyncMode === "none") {
        if (
          isExternalChannel &&
          (profileRemoteChannelIds.has(remoteChannel.id) ||
            mapArenaVisibility(remoteChannel.visibility) === "private")
        ) {
          await upsertChannelCollaborator({
            channelId: existingChannel.id,
            userId: params.userId,
            canAddBlocks: detectArenaRemoteCollaboratorCanAdd(
              remoteChannel as unknown as Parameters<
                typeof detectArenaRemoteCollaboratorCanAdd
              >[0],
              {
                fromUserProfileContents: profileRemoteChannelIds.has(
                  remoteChannel.id
                ),
              }
            ),
            source: "arena_pull_sync",
          });
        }
        channelsSkippedUnchanged += 1;
        continue;
      }

      const needsOwnerRepair =
        Boolean(existingChannel) &&
        existingChannel.ownerId === params.userId &&
        isExternalChannel;
      const needsTimestampRepair =
        Boolean(existingChannel) &&
        (await channelHasSyncStampedConnections(
          existingChannel.id,
          existingChannel.lastSyncedAt
        ));
      const needsPositionRepair =
        Boolean(existingChannel) &&
        (existingChannel.positionOrderVersion ?? 1) <
          CANONICAL_POSITION_ORDER_VERSION;
      const remoteBlockCount =
        typeof remoteChannel.counts?.blocks === "number"
          ? remoteChannel.counts.blocks
          : typeof remoteChannel.counts?.contents === "number"
            ? remoteChannel.counts.contents
            : null;
      let localActiveBlockCount: number | null = null;
      if (existingChannel && remoteBlockCount !== null) {
        const [countRow] = await db
          .select({
            count: sql<number>`count(*) filter (where ${connections.syncState} <> 'archived_local_only')::int`,
          })
          .from(connections)
          .where(eq(connections.channelId, existingChannel.id));
        localActiveBlockCount = Number(countRow?.count ?? 0);
      }

      if (
        existingChannel &&
        isChannelSyncUpToDate({
          remoteUpdatedAt: remoteChannel.updated_at,
          localLastSyncedAt: existingChannel.lastSyncedAt,
          forceFull: params.forceFull,
          needsOwnerRepair,
          needsTimestampRepair,
          needsPositionRepair,
          remoteBlockCount,
          localBlockCount: localActiveBlockCount,
        })
      ) {
        if (
          isExternalChannel &&
          (profileRemoteChannelIds.has(remoteChannel.id) ||
            mapArenaVisibility(remoteChannel.visibility) === "private")
        ) {
          await upsertChannelCollaborator({
            channelId: existingChannel.id,
            userId: params.userId,
            canAddBlocks: detectArenaRemoteCollaboratorCanAdd(
              remoteChannel as unknown as Parameters<
                typeof detectArenaRemoteCollaboratorCanAdd
              >[0],
              {
                fromUserProfileContents: profileRemoteChannelIds.has(
                  remoteChannel.id
                ),
              }
            ),
            source: "arena_pull_sync",
          });
        }
        // Still upgrade owned pull_mirror Are.na channels to bidirectional when write scope is active
        if (
          !isExternalChannel &&
          hasWriteScope &&
          existingChannel.bridgeSyncMode === "pull_mirror" &&
          existingChannel.arenaChannelId !== null
        ) {
          await db
            .update(channels)
            .set({ bridgeSyncMode: "bidirectional" })
            .where(eq(channels.id, existingChannel.id));
        }
        channelsSkippedUnchanged += 1;
        continue;
      }

      const now = new Date();
      const canonicalChannelTimes = resolveCanonicalChannelTimestamps({
        remoteCreatedAt: remoteChannel.created_at,
        remoteUpdatedAt: remoteChannel.updated_at,
        existingCreatedAt: existingChannel?.createdAt ?? null,
        existingUpdatedAt: existingChannel?.updatedAt ?? null,
        fallbackNow: now,
      });
      let localChannel = existingChannel;
      const resolvedBridgeSyncMode = resolveOwnedChannelBridgeSyncMode({
        isExternalChannel,
        hasWriteScope,
        existingMode: existingChannel?.bridgeSyncMode ?? null,
      });

      if (localChannel) {
        const shouldUpdateBridgeMode =
          isExternalChannel ||
          (hasWriteScope &&
            localChannel.bridgeSyncMode === "pull_mirror" &&
            localChannel.arenaChannelId !== null);
        const [updated] = await db
          .update(channels)
          .set({
            ownerId: channelOwnerId,
            title: remoteChannel.title,
            descriptionMd:
              remoteChannel.description?.markdown ?? localChannel.descriptionMd,
            visibility: mapArenaVisibility(remoteChannel.visibility),
            arenaSlug: remoteChannel.slug,
            positionOrderVersion: CANONICAL_POSITION_ORDER_VERSION,
            ...(shouldUpdateBridgeMode
              ? { bridgeSyncMode: resolvedBridgeSyncMode }
              : {}),
            createdAt: canonicalChannelTimes.createdAt,
            updatedAt: canonicalChannelTimes.updatedAt,
          })
          .where(eq(channels.id, localChannel.id))
          .returning();
        localChannel = updated;
      } else {
        const uniqueSlug = await ensureUniqueChannelSlug(remoteChannel.slug);
        const [created] = await db
          .insert(channels)
          .values({
            ownerId: channelOwnerId,
            slug: uniqueSlug,
            title: remoteChannel.title,
            descriptionMd: remoteChannel.description?.markdown ?? null,
            visibility: mapArenaVisibility(remoteChannel.visibility),
            arenaChannelId: remoteChannel.id,
            arenaSlug: remoteChannel.slug,
            bridgeSyncMode: resolvedBridgeSyncMode,
            positionOrderVersion: CANONICAL_POSITION_ORDER_VERSION,
            localAddedAt: now,
            createdAt: canonicalChannelTimes.createdAt,
            updatedAt: canonicalChannelTimes.updatedAt,
          })
          .returning();
        localChannel = created;
      }

      if (
        isExternalChannel &&
        (profileRemoteChannelIds.has(remoteChannel.id) ||
          mapArenaVisibility(remoteChannel.visibility) === "private")
      ) {
        await upsertChannelCollaborator({
          channelId: localChannel.id,
          userId: params.userId,
          canAddBlocks: detectArenaRemoteCollaboratorCanAdd(
            remoteChannel as unknown as Parameters<
              typeof detectArenaRemoteCollaboratorCanAdd
            >[0],
            {
              fromUserProfileContents: profileRemoteChannelIds.has(
                remoteChannel.id
              ),
            }
          ),
          source: "arena_pull_sync",
        });
      }

      const seenRemoteConnectionIds = new Set<number>();
      const seenRemoteBlockIds = new Set<number>();
      let contentPage = 1;
      let hasMoreContents = true;
      let fallbackPosition = 0;

      let channelDeletedMidPull = false;

      while (hasMoreContents) {
        if (contentPage > 1) {
          const [stillExists] = await db
            .select({ id: channels.id })
            .from(channels)
            .where(eq(channels.id, localChannel.id))
            .limit(1);
          if (!stillExists) {
            channelDeletedMidPull = true;
            break;
          }
        }

        const pageRes = await client.channels.contents(remoteChannel.slug, {
          page: contentPage,
          per: 50,
          sort: "position_desc",
        });

        const pageItems = pageRes.data ?? [];

        // Batch-prefetch existing blocks & channel connections for this 50-item page (eliminates N+1)
        const pageArenaBlockIds = Array.from(
          new Set(
            pageItems
              .filter((item) => item.type !== "Channel" && typeof item.id === "number")
              .map((item) => item.id)
          )
        );
        const prefetchedBlocksByArenaId = new Map<
          number,
          typeof blocks.$inferSelect
        >();
        const prefetchedConnsByBlockId = new Map<
          string,
          typeof connections.$inferSelect
        >();
        if (pageArenaBlockIds.length > 0) {
          const existingPageBlocks = await db
            .select()
            .from(blocks)
            .where(inArray(blocks.arenaBlockId, pageArenaBlockIds));
          const pageLocalBlockIds: string[] = [];
          for (const b of existingPageBlocks) {
            if (b.arenaBlockId !== null) {
              prefetchedBlocksByArenaId.set(b.arenaBlockId, b);
            }
            pageLocalBlockIds.push(b.id);
          }
          if (pageLocalBlockIds.length > 0) {
            const existingPageConns = await db
              .select()
              .from(connections)
              .where(
                and(
                  eq(connections.channelId, localChannel.id),
                  inArray(connections.blockId, pageLocalBlockIds)
                )
              );
            for (const c of existingPageConns) {
              prefetchedConnsByBlockId.set(c.blockId, c);
            }
          }
        }

        for (const item of pageItems) {
          fallbackPosition += 1;
          if (item.type === "Channel") {
            continue;
          }

          seenRemoteBlockIds.add(item.id);
          const remoteConnId = item.connection?.id ?? null;
          if (remoteConnId !== null) {
            seenRemoteConnectionIds.add(remoteConnId);
          }

          const prefetchedBlock = prefetchedBlocksByArenaId.get(item.id) ?? null;
          const prefetchedConnection = prefetchedBlock
            ? (prefetchedConnsByBlockId.get(prefetchedBlock.id) ?? null)
            : null;

          const pulled = await pullSingleRemoteBlock({
            remoteBlock: item,
            localChannelId: localChannel.id,
            actorUserId: params.userId,
            myArenaUserId,
            myArenaSlug: arenaUsername,
            fallbackExternalAuthorId: isExternalChannel ? channelOwnerId : null,
            position: mapArenaPositionToLocalPosition(
              item.connection?.position,
              fallbackPosition
            ),
            isPinned: Boolean(item.connection?.pinned),
            arenaConnectionId: remoteConnId,
            connectedAt: item.connection?.connected_at ?? null,
            forceFull: params.forceFull,
            prefetchedBlock,
            prefetchedConnection,
            authorCache,
          });

          if (!pulled.skippedUnchanged) {
            blocksPulled += 1;
          }
          if (pulled.mediaArchived) mediaArchived += 1;
          if (pulled.conflictDetected) conflictsDetected += 1;
        }

        hasMoreContents = Boolean(
          pageRes.meta?.has_more_pages && pageItems.length > 0
        );
        contentPage = pageRes.meta?.next_page ?? contentPage + 1;
        if (contentPage > 200) break;
        if (hasMoreContents) {
          await sleep(PULL_PAGE_PACING_MS);
        }
      }

      if (channelDeletedMidPull) {
        continue;
      }

      // Archive-first reconciliation: transition disappeared connections to archived_local_only
      // without EVER deleting local rows or /data/media files.
      const localConns = await db
        .select({
          id: connections.id,
          blockId: connections.blockId,
          syncState: connections.syncState,
          arenaConnectionId: connections.arenaConnectionId,
          arenaBlockId: blocks.arenaBlockId,
        })
        .from(connections)
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .where(eq(connections.channelId, localChannel.id));

      const reconciled = reconcilePulledChannelConnections(
        localConns,
        seenRemoteConnectionIds,
        seenRemoteBlockIds
      );

      if (reconciled.archivedIds.length > 0) {
        await db
          .update(connections)
          .set({ syncState: "archived_local_only" })
          .where(inArray(connections.id, reconciled.archivedIds));
        connectionsArchived += reconciled.archivedIds.length;

        // Single set-based UPDATE for blocks with no remaining active synced connections
        const archivedIdSet = new Set(reconciled.archivedIds);
        const affectedBlockIds = Array.from(
          new Set(
            localConns
              .filter((c) => archivedIdSet.has(c.id))
              .map((c) => c.blockId)
          )
        );
        if (affectedBlockIds.length > 0) {
          await db
            .update(blocks)
            .set({ syncState: "archived_local_only" })
            .where(
              and(
                inArray(blocks.id, affectedBlockIds),
                eq(blocks.syncState, "synced"),
                sql`NOT EXISTS (
                  SELECT 1 FROM ${connections}
                  WHERE ${connections.blockId} = ${blocks.id}
                    AND ${connections.syncState} = 'synced'
                )`
              )
            );
        }
      }

      const remoteUpdatedMs = parseIsoTimestampMs(remoteChannel.updated_at);
      await db
        .update(channels)
        .set({ lastSyncedAt: new Date(Math.max(Date.now(), remoteUpdatedMs)) })
        .where(eq(channels.id, localChannel.id));

      channelsSynced += 1;

      await params.onProgress?.({
        phase: "pulling-channels",
        processed: idx + 1,
        total: totalChannels,
        percent: Math.min(95, Math.round(((idx + 1) / totalChannels) * 90) + 5),
        message: `Synced ${channelsSynced}/${totalChannels} channels (${blocksPulled} blocks pulled, ${mediaArchived} media verified)…`,
      });
    }

    // Autopilot periodic refresh for active mirrored Are.na groups (Pass 80)
    try {
      const groupRefresh = await refreshMirroredGroupsForUser({
        userId: params.userId,
        bypassCache: params.bypassCache ?? true,
      });
      channelsSynced += groupRefresh.channelsMirrored;
    } catch {
      // Non-fatal: individual group refresh errors must not fail the user sync run
    }

    // Pull 1 page of the connected user's Are.na network feed (excluding own actions)
    // and organically cache blocks into discovery_items for Explore.
    try {
      const [{ normalizeArenaActivity }, { cacheViewedArenaBlocks }] =
        await Promise.all([
          import("@/lib/arena-mirror"),
          import("@/lib/discovery-arena"),
        ]);
      const feedRes = await client.me.feed({ limit: 30 });
      const networkBlocks = (feedRes.data ?? [])
        .map((activity) => normalizeArenaActivity(activity))
        .filter((entry) => {
          if (!entry.block) return false;
          if (
            myArenaUserId !== null &&
            entry.actor.id !== null &&
            entry.actor.id === myArenaUserId
          ) {
            return false;
          }
          if (
            arenaUsername &&
            entry.actor.slug &&
            entry.actor.slug.toLowerCase() === arenaUsername.toLowerCase()
          ) {
            return false;
          }
          return true;
        })
        .map((entry) => entry.block!);

      if (networkBlocks.length > 0) {
        await cacheViewedArenaBlocks(networkBlocks, { maxItems: 24 });
      }
    } catch {
      // Non-fatal: network feed caching is opportunistic
    }

    // Gate idempotent legacy ownership/timestamp repair sweeps behind forceFull or 24h TTL
    const nowRepairMs = Date.now();
    const lastRepairMs = lastRepairRunByUser.get(params.userId) ?? 0;
    const shouldRunLegacyRepair =
      Boolean(params.forceFull) ||
      nowRepairMs - lastRepairMs >= LEGACY_REPAIR_INTERVAL_MS;

    if (shouldRunLegacyRepair) {
      lastRepairRunByUser.set(params.userId, nowRepairMs);
      try {
        const { repairSyncedOwnershipForUser } = await import(
          "@/lib/ownership-repair"
        );
        await repairSyncedOwnershipForUser({
          userId: params.userId,
          myArenaUserId,
          myArenaUsername: arenaUsername ?? null,
        });
      } catch {
        // Non-fatal repair pass
      }

      try {
        await repairSyncedTimestamps();
      } catch {
        // Non-fatal timestamp repair pass
      }

      try {
        await repairDatabaseBlocks({ maxWebEnrich: 12 });
      } catch {
        // Non-fatal block media/snippet repair pass
      }
    }

    const readScopeCheck = canRunPushSyncForScope(cred?.scope);
    const notice = readScopeCheck.allowed ? null : readScopeCheck.notice;

    if (manageRunLifecycle) {
      await finalizeSyncRun(syncRunId, {
        status: "completed",
        channelsSynced,
        blocksPulled,
        blocksPushed: 0,
        mediaArchived,
        errorSummary: notice,
      });
    }

    return {
      syncRunId,
      channelsSynced,
      channelsSkippedUnchanged,
      blocksPulled,
      mediaArchived,
      connectionsArchived,
      conflictsDetected,
      notice,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Pull sync failed unexpectedly.";
    if (manageRunLifecycle) {
      await finalizeSyncRun(syncRunId, {
        status: "failed",
        channelsSynced,
        blocksPulled,
        blocksPushed: 0,
        mediaArchived,
        errorSummary: message,
      });
    }
    throw error;
  }
}

/**
 * Pushes local edits, new blocks, connections, reorders, and comments from
 * `bidirectional` channels back to Are.na with `silent: true`.
 * - Strictly requires `arena_credentials.scope === 'write'`.
 * - NEVER re-pushes `archived_local_only`, `online_pruned_at != null`, or `conflict` records.
 */
export async function runUserPushSync(params: {
  userId: string;
  syncRunId?: string | null;
  skipLifecycleFinalize?: boolean;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
  clientOverride?: ArenaV3Client;
}): Promise<PushSyncResult> {
  const manageRunLifecycle = !params.skipLifecycleFinalize;
  const syncRunId = await createOrMarkRunRunning(
    params.userId,
    "push",
    params.syncRunId
  );

  let channelsSynced = 0;
  let blocksPushed = 0;
  let connectionsPushed = 0;
  let commentsPushed = 0;
  let skippedArchivedOrPruned = 0;

  try {
    const [cred] = await db
      .select()
      .from(arenaCredentials)
      .where(eq(arenaCredentials.userId, params.userId))
      .limit(1);

    const scopeCheck = canRunPushSyncForScope(cred?.scope);
    if (!scopeCheck.allowed && !params.clientOverride) {
      if (manageRunLifecycle) {
        await finalizeSyncRun(syncRunId, {
          status: "completed",
          channelsSynced: 0,
          blocksPulled: 0,
          blocksPushed: 0,
          mediaArchived: 0,
          errorSummary: scopeCheck.notice,
        });
      }
      return {
        syncRunId,
        channelsSynced: 0,
        blocksPushed: 0,
        connectionsPushed: 0,
        commentsPushed: 0,
        skippedArchivedOrPruned: 0,
        skippedReadOnly: true,
        notice: scopeCheck.notice,
      };
    }

    const resolved = await resolveArenaTokenForUser(params.userId);
    const client =
      params.clientOverride ?? createArenaV3Client({ resolved });

    const bidirChannels = await db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.ownerId, params.userId),
          eq(channels.bridgeSyncMode, "bidirectional")
        )
      )
      .orderBy(desc(channels.updatedAt));

    const pushErrors: string[] = [];

    // Prefetch all pending_push comments for this user once (eliminates per-block N+1 queries)
    const allPendingComments = await db
      .select()
      .from(comments)
      .where(
        and(
          eq(comments.authorId, params.userId),
          eq(comments.syncState, "pending_push")
        )
      )
      .orderBy(asc(comments.createdAt));

    const pendingCommentsByBlockId = new Map<
      string,
      Array<typeof comments.$inferSelect>
    >();
    for (const c of allPendingComments) {
      const list = pendingCommentsByBlockId.get(c.blockId) ?? [];
      list.push(c);
      pendingCommentsByBlockId.set(c.blockId, list);
    }

    // Identify bidirectional channels that actually have pending connection/block/comment work
    const bidirChannelIds = bidirChannels.map((c) => c.id);
    const channelsWithPendingWork = new Set<string>();
    if (bidirChannelIds.length > 0) {
      const pendingBlockIdsWithComments = Array.from(
        pendingCommentsByBlockId.keys()
      );
      const pendingConditions = [
        eq(connections.syncState, "pending_push"),
        eq(blocks.syncState, "pending_push"),
      ];
      if (pendingBlockIdsWithComments.length > 0) {
        pendingConditions.push(
          inArray(connections.blockId, pendingBlockIdsWithComments)
        );
      }
      const pendingChannelRows = await db
        .selectDistinct({ channelId: connections.channelId })
        .from(connections)
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .where(
          and(
            inArray(connections.channelId, bidirChannelIds),
            or(...pendingConditions)
          )
        );
      for (const row of pendingChannelRows) {
        channelsWithPendingWork.add(row.channelId);
      }
    }

    for (let idx = 0; idx < bidirChannels.length; idx++) {
      let ch = bidirChannels[idx];
      let channelChangedRemotely = false;

      const needsChannelCreateOrMeta =
        !ch.arenaChannelId ||
        !ch.lastSyncedAt ||
        ch.updatedAt > ch.lastSyncedAt;
      if (!needsChannelCreateOrMeta && !channelsWithPendingWork.has(ch.id)) {
        continue;
      }

      try {
        // 1. Create or update the remote Are.na channel
        if (!ch.arenaChannelId) {
          const createdChannel = await client.channels.create({
            title: ch.title,
            visibility: mapLocalVisibilityToArena(ch.visibility),
            ...(ch.descriptionMd ? { description: ch.descriptionMd } : {}),
          });
          const [updatedCh] = await db
            .update(channels)
            .set({
              arenaChannelId: createdChannel.id,
              arenaSlug: createdChannel.slug,
              lastSyncedAt: new Date(),
            })
            .where(eq(channels.id, ch.id))
            .returning();
          ch = updatedCh;
          channelChangedRemotely = true;
        } else if (!ch.lastSyncedAt || ch.updatedAt > ch.lastSyncedAt) {
          await client.channels.update(ch.arenaChannelId, {
            title: ch.title,
            visibility: mapLocalVisibilityToArena(ch.visibility),
            ...(ch.descriptionMd !== null
              ? { description: ch.descriptionMd }
              : {}),
          });
          channelChangedRemotely = true;
        }
      } catch (channelErr) {
        const errMsg =
          channelErr instanceof Error
            ? channelErr.message
            : "Channel sync error";
        pushErrors.push(`Channel "${ch.title}": ${errMsg}`);
        continue;
      }

      if (!ch.arenaChannelId) continue;

      // Skip loading connections when only channel metadata needed pushing and no item work exists
      if (!channelsWithPendingWork.has(ch.id)) {
        if (channelChangedRemotely) {
          await db
            .update(channels)
            .set({ lastSyncedAt: new Date() })
            .where(eq(channels.id, ch.id));
          channelsSynced += 1;
        }
        continue;
      }

      // 2. Inspect connections & blocks inside this bidirectional channel
      const channelConns = await db
        .select({
          connection: connections,
          block: blocks,
        })
        .from(connections)
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .where(eq(connections.channelId, ch.id))
        .orderBy(asc(connections.position), asc(connections.connectedAt));

      for (let posIdx = 0; posIdx < channelConns.length; posIdx++) {
        const { connection, block } = channelConns[posIdx];

        // Support nested Channel blocks when the linked channel has an arenaChannelId
        if (block.type === "Channel") {
          if (
            block.linkedChannelId &&
            isEligibleForPush(connection) &&
            !connection.arenaConnectionId
          ) {
            try {
              const [linkedCh] = await db
                .select({ arenaChannelId: channels.arenaChannelId })
                .from(channels)
                .where(eq(channels.id, block.linkedChannelId))
                .limit(1);
              if (linkedCh?.arenaChannelId) {
                const connRes = await withArenaConnectionRetry(
                  () =>
                    client.connections.create({
                      connectable_id: linkedCh.arenaChannelId!,
                      connectable_type: "Channel",
                      channel_ids: [ch.arenaChannelId!],
                      silent: true,
                    }),
                  { lockKey: `${params.userId}:ch:${ch.arenaChannelId}` }
                );
                const createdConn = connRes.data?.[0];
                await db
                  .update(connections)
                  .set({
                    syncState: "synced",
                    ...(createdConn?.id
                      ? { arenaConnectionId: createdConn.id }
                      : {}),
                  })
                  .where(eq(connections.id, connection.id));
                connectionsPushed += 1;
                channelChangedRemotely = true;
              }
            } catch (nestedErr) {
              const errMsg =
                nestedErr instanceof Error
                  ? nestedErr.message
                  : "Nested channel connect failed";
              pushErrors.push(`Nested channel in "${ch.title}": ${errMsg}`);
            }
          }
          continue;
        }

        // Strict archive-first & anti-prune-reupload guard
        if (
          connection.syncState === "archived_local_only" ||
          connection.onlinePrunedAt !== null ||
          block.syncState === "archived_local_only" ||
          block.onlinePrunedAt !== null
        ) {
          skippedArchivedOrPruned += 1;
          continue;
        }

        try {
          let currentArenaBlockId = block.arenaBlockId;
          let resolvedConnectionId = connection.arenaConnectionId;

          // Ensure localVerifiedSha256 is recorded for local file-backed blocks.
          // When uploading a brand-new binary block, we hash the already-read upload
          // buffer directly below to avoid reading the file from disk twice.
          let verifiedSha256 =
            block.localVerifiedSha256 ?? connection.localVerifiedSha256 ?? null;
          const willReadFileForNewUpload =
            isEligibleForPush(block) &&
            !currentArenaBlockId &&
            Boolean(block.localFilePath) &&
            (block.type === "Image" || block.type === "Attachment");
          if (!verifiedSha256 && block.localFilePath && !willReadFileForNewUpload) {
            const diskHash = await verifyMediaFileSha256(
              block.localFilePath
            ).catch(() => null);
            if (diskHash) {
              verifiedSha256 = diskHash;
            }
          }

          // 2a. Push pending block creation or metadata edits
          if (isEligibleForPush(block)) {
            if (!currentArenaBlockId) {
              let createdRemote: ArenaBlock | null = null;
              const channelLockKey = `${params.userId}:ch:${ch.arenaChannelId}`;

              if (
                block.localFilePath &&
                (block.type === "Image" || block.type === "Attachment")
              ) {
                const pushCheck = evaluateArenaPushEligibility({
                  blockType: block.type,
                  fileSizeBytes: block.fileSizeBytes,
                  mimeType: block.mimeType,
                  localFilePath: block.localFilePath,
                });
                if (!pushCheck.eligible) {
                  const prevSnapshot =
                    block.arenaSnapshotJson &&
                    typeof block.arenaSnapshotJson === "object"
                      ? (block.arenaSnapshotJson as Record<string, unknown>)
                      : {};
                  const prevLocalMeta =
                    prevSnapshot.localMediaMeta &&
                    typeof prevSnapshot.localMediaMeta === "object"
                      ? (prevSnapshot.localMediaMeta as Record<string, unknown>)
                      : {};
                  await db
                    .update(blocks)
                    .set({
                      syncState: "local_only",
                      arenaSnapshotJson: {
                        ...prevSnapshot,
                        localMediaMeta: {
                          ...prevLocalMeta,
                          localOnlyReason: pushCheck.reason,
                        },
                      },
                      updatedAt: new Date(),
                    })
                    .where(eq(blocks.id, block.id));
                  await db
                    .update(connections)
                    .set({ syncState: "local_only" })
                    .where(eq(connections.id, connection.id));
                  skippedArchivedOrPruned += 1;
                  continue;
                }

                const fileBuffer = await readMediaFile(block.localFilePath);
                if (!verifiedSha256 && fileBuffer.byteLength > 0) {
                  verifiedSha256 = createHash("sha256")
                    .update(fileBuffer)
                    .digest("hex");
                }
                const filename =
                  (block.title && /\.[a-z0-9]{1,8}$/i.test(block.title)
                    ? block.title
                    : path.basename(block.localFilePath)) || "upload.bin";
                const contentType = block.mimeType || "application/octet-stream";

                createdRemote = await withArenaConnectionRetry(
                  () =>
                    client.uploadFileToArena({
                      filename,
                      contentType,
                      data: new Uint8Array(fileBuffer),
                      channels: [{ id: ch.arenaChannelId! }],
                      ...(block.title ? { title: block.title } : {}),
                      ...(block.descriptionMd
                        ? { description: block.descriptionMd }
                        : {}),
                      ...(block.altText ? { altText: block.altText } : {}),
                      silent: true,
                    }),
                  { lockKey: channelLockKey }
                );
              } else if (
                block.sourceUrl &&
                (block.type === "Link" || block.type === "Media")
              ) {
                createdRemote = await withArenaConnectionRetry(
                  () =>
                    client.blocks.create({
                      value: block.sourceUrl!,
                      ...(block.title ? { title: block.title } : {}),
                      ...(block.descriptionMd
                        ? { description: block.descriptionMd }
                        : {}),
                      original_source_url: block.sourceUrl!,
                      channels: [{ id: ch.arenaChannelId! }],
                      silent: true,
                    }),
                  { lockKey: channelLockKey }
                );
              } else {
                const textValue = (
                  block.contentMd ||
                  block.descriptionMd ||
                  block.title ||
                  ""
                ).trim();
                if (textValue) {
                  createdRemote = await withArenaConnectionRetry(
                    () =>
                      client.blocks.create({
                        value: textValue,
                        ...(block.title ? { title: block.title } : {}),
                        ...(block.descriptionMd
                          ? { description: block.descriptionMd }
                          : {}),
                        channels: [{ id: ch.arenaChannelId! }],
                        silent: true,
                      }),
                    { lockKey: channelLockKey }
                  );
                }
              }

              if (createdRemote) {
                currentArenaBlockId = createdRemote.id;
                resolvedConnectionId =
                  createdRemote.connection?.id ?? resolvedConnectionId;

                // Backfill arenaConnectionId immediately if create response omitted it
                if (!resolvedConnectionId && ch.arenaSlug) {
                  try {
                    const topContents = await client.channels.contents(
                      ch.arenaSlug,
                      {
                        page: 1,
                        per: 10,
                        sort: "position_desc",
                      }
                    );
                    const matched = (topContents.data ?? []).find(
                      (item) => item.id === createdRemote!.id
                    );
                    if (matched?.connection?.id) {
                      resolvedConnectionId = matched.connection.id;
                    }
                  } catch {
                    // Best-effort backfill; next pull will also populate it
                  }
                }

                const now = new Date();
                const baseline: SyncBaselineSnapshot = {
                  title: block.title,
                  descriptionMd: block.descriptionMd,
                  contentMd: block.contentMd,
                  remoteUpdatedAt:
                    createdRemote.updated_at ?? now.toISOString(),
                };

                await db
                  .update(blocks)
                  .set({
                    arenaBlockId: createdRemote.id,
                    arenaSourceUrl: buildArenaBlockUrl(createdRemote.id),
                    syncState: "synced",
                    ...(verifiedSha256
                      ? { localVerifiedSha256: verifiedSha256 }
                      : {}),
                    arenaSnapshotJson: {
                      ...(block.arenaSnapshotJson ?? {}),
                      id: createdRemote.id,
                      type: createdRemote.type,
                      updated_at: createdRemote.updated_at,
                      syncBaseline: baseline,
                    },
                  })
                  .where(eq(blocks.id, block.id));

                await db
                  .update(connections)
                  .set({
                    syncState: "synced",
                    ...(resolvedConnectionId
                      ? { arenaConnectionId: resolvedConnectionId }
                      : {}),
                    ...(verifiedSha256
                      ? { localVerifiedSha256: verifiedSha256 }
                      : {}),
                  })
                  .where(eq(connections.id, connection.id));

                blocksPushed += 1;
                connectionsPushed += 1;
                channelChangedRemotely = true;
              }
            } else {
              // Update metadata on existing remote block
              const updatedRemote = await client.blocks.update(
                currentArenaBlockId,
                {
                  ...(block.title !== null ? { title: block.title } : {}),
                  ...(block.descriptionMd !== null
                    ? { description: block.descriptionMd }
                    : {}),
                  ...(block.type === "Text" && block.contentMd !== null
                    ? { content: block.contentMd }
                    : {}),
                  ...(block.altText !== null ? { alt_text: block.altText } : {}),
                }
              );

              const baseline: SyncBaselineSnapshot = {
                title: block.title,
                descriptionMd: block.descriptionMd,
                contentMd: block.contentMd,
                remoteUpdatedAt:
                  updatedRemote.updated_at ?? new Date().toISOString(),
              };

              await db
                .update(blocks)
                .set({
                  syncState: "synced",
                  ...(verifiedSha256
                    ? { localVerifiedSha256: verifiedSha256 }
                    : {}),
                  arenaSnapshotJson: {
                    ...(block.arenaSnapshotJson ?? {}),
                    updated_at: updatedRemote.updated_at,
                    syncBaseline: baseline,
                  },
                })
                .where(eq(blocks.id, block.id));

              blocksPushed += 1;
              channelChangedRemotely = true;
            }
          }

          // 2b. Push pending connection creation or reordering (silent: true)
          if (currentArenaBlockId && isEligibleForPush(connection)) {
            if (!resolvedConnectionId) {
              const connRes = await withArenaConnectionRetry(
                () =>
                  client.connections.create({
                    connectable_id: currentArenaBlockId!,
                    connectable_type: "Block",
                    channel_ids: [ch.arenaChannelId!],
                    silent: true,
                  }),
                { lockKey: `${params.userId}:ch:${ch.arenaChannelId}` }
              );
              const createdConn = connRes.data?.[0];
              await db
                .update(connections)
                .set({
                  syncState: "synced",
                  ...(createdConn?.id
                    ? { arenaConnectionId: createdConn.id }
                    : {}),
                  ...(verifiedSha256
                    ? { localVerifiedSha256: verifiedSha256 }
                    : {}),
                })
                .where(eq(connections.id, connection.id));
              connectionsPushed += 1;
              channelChangedRemotely = true;
            } else {
              await withArenaConnectionRetry(
                () =>
                  client.connections.move(resolvedConnectionId!, {
                    movement: "insert_at",
                    position: posIdx + 1,
                  }),
                { lockKey: `${params.userId}:ch:${ch.arenaChannelId}` }
              );
              await db
                .update(connections)
                .set({
                  syncState: "synced",
                  ...(verifiedSha256
                    ? { localVerifiedSha256: verifiedSha256 }
                    : {}),
                })
                .where(eq(connections.id, connection.id));
              connectionsPushed += 1;
              channelChangedRemotely = true;
            }
          }

          // 2c. Push pending comments posted locally on this synced block (from batch prefetch)
          if (currentArenaBlockId) {
            const pendingComments = pendingCommentsByBlockId.get(block.id) ?? [];
            if (pendingComments.length > 0) {
              pendingCommentsByBlockId.delete(block.id);
              for (const comment of pendingComments) {
                if (comment.arenaCommentId !== null) {
                  await db
                    .update(comments)
                    .set({ syncState: "synced" })
                    .where(eq(comments.id, comment.id));
                  continue;
                }
                const createdComment = await client.blocks.createComment(
                  currentArenaBlockId,
                  { body: comment.bodyMd }
                );
                await db
                  .update(comments)
                  .set({
                    arenaCommentId: createdComment.id,
                    syncState: "synced",
                  })
                  .where(eq(comments.id, comment.id));
                commentsPushed += 1;
                channelChangedRemotely = true;
              }
            }
          }
        } catch (itemErr) {
          const errMsg =
            itemErr instanceof Error ? itemErr.message : "Block push failed";
          pushErrors.push(
            `Block "${block.title || block.id.slice(0, 8)}": ${errMsg}`
          );
          // Isolate per-item errors so remaining items still mirror reliably
        }
      }

      if (channelChangedRemotely) {
        await db
          .update(channels)
          .set({ lastSyncedAt: new Date() })
          .where(eq(channels.id, ch.id));
        channelsSynced += 1;
      }

      await params.onProgress?.({
        phase: "pushing-channels",
        processed: idx + 1,
        total: Math.max(bidirChannels.length, 1),
        percent: Math.min(
          95,
          Math.round(((idx + 1) / Math.max(bidirChannels.length, 1)) * 90) + 5
        ),
        message: `Pushed ${blocksPushed} blocks, ${connectionsPushed} connections, ${commentsPushed} comments…`,
      });
    }

    const partialNotice =
      pushErrors.length > 0
        ? `Partial push issues (${pushErrors.length}): ${pushErrors.slice(0, 3).join("; ")}`
        : null;

    if (manageRunLifecycle) {
      await finalizeSyncRun(syncRunId, {
        status: "completed",
        channelsSynced,
        blocksPulled: 0,
        blocksPushed,
        mediaArchived: 0,
        errorSummary: partialNotice,
      });
    }

    return {
      syncRunId,
      channelsSynced,
      blocksPushed,
      connectionsPushed,
      commentsPushed,
      skippedArchivedOrPruned,
      skippedReadOnly: false,
      notice: partialNotice,
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Push sync failed unexpectedly.";
    if (manageRunLifecycle) {
      await finalizeSyncRun(syncRunId, {
        status: "failed",
        channelsSynced,
        blocksPulled: 0,
        blocksPushed,
        mediaArchived: 0,
        errorSummary: message,
      });
    }
    throw error;
  }
}

/**
 * Runs a coordinated bidirectional account sync: push pending local changes first
 * (skipping cleanly if the user's token is read-only), then pull remote Are.na
 * updates and archive media locally with SHA-256 verification.
 */
export async function runUserBidirectionalSync(params: {
  userId: string;
  syncRunId?: string | null;
  forceFull?: boolean;
  bypassCache?: boolean;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
}): Promise<BidirectionalSyncResult> {
  const syncRunId = await createOrMarkRunRunning(
    params.userId,
    "bidirectional",
    params.syncRunId
  );

  try {
    const push = await runUserPushSync({
      userId: params.userId,
      syncRunId,
      skipLifecycleFinalize: true,
      onProgress: params.onProgress,
    });

    const pull = await runUserPullSync({
      userId: params.userId,
      syncRunId,
      forceFull: params.forceFull,
      bypassCache: params.bypassCache ?? true,
      skipLifecycleFinalize: true,
      onProgress: params.onProgress,
    });

    await finalizeSyncRun(syncRunId, {
      status: "completed",
      channelsSynced: Math.max(pull.channelsSynced, push.channelsSynced),
      blocksPulled: pull.blocksPulled,
      blocksPushed: push.blocksPushed,
      mediaArchived: pull.mediaArchived,
      errorSummary: push.notice ?? pull.notice,
    });

    return { syncRunId, pull, push };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Bidirectional sync failed unexpectedly.";
    await finalizeSyncRun(syncRunId, {
      status: "failed",
      channelsSynced: 0,
      blocksPulled: 0,
      blocksPushed: 0,
      mediaArchived: 0,
      errorSummary: message,
    });
    throw error;
  }
}

export interface AutopilotUserScheduleRow {
  userId: string;
  scope: ArenaTokenScope;
  syncIntervalMinutes: number;
  pruneIntervalMinutes: number;
  autoPruneEnabled: boolean;
  lastAutoSyncAt: Date | null;
  lastAutoPruneAt: Date | null;
}

/**
 * Loads all connected Are.na users alongside their per-user autopilot sync and
 * auto-prune interval preferences for the 1-minute BullMQ coordinator tick.
 */
export async function listUsersForAutopilotTick(): Promise<
  AutopilotUserScheduleRow[]
> {
  const rows = await db
    .select({
      userId: arenaCredentials.userId,
      scope: arenaCredentials.scope,
      syncIntervalMinutes: userPreferences.syncIntervalMinutes,
      pruneIntervalMinutes: userPreferences.pruneIntervalMinutes,
      autoPruneEnabled: userPreferences.autoPruneEnabled,
      lastAutoSyncAt: userPreferences.lastAutoSyncAt,
      lastAutoPruneAt: userPreferences.lastAutoPruneAt,
    })
    .from(arenaCredentials)
    .leftJoin(
      userPreferences,
      eq(userPreferences.userId, arenaCredentials.userId)
    )
    .where(isNotNull(arenaCredentials.accessTokenEnc));

  return rows.map((r) => ({
    userId: r.userId,
    scope: r.scope,
    syncIntervalMinutes:
      r.syncIntervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES,
    pruneIntervalMinutes:
      r.pruneIntervalMinutes ?? DEFAULT_PRUNE_INTERVAL_MINUTES,
    autoPruneEnabled: Boolean(r.autoPruneEnabled ?? false),
    lastAutoSyncAt: r.lastAutoSyncAt ?? null,
    lastAutoPruneAt: r.lastAutoPruneAt ?? null,
  }));
}

export async function markUserAutoSyncRan(
  userId: string,
  ranAt = new Date()
): Promise<void> {
  await db
    .insert(userPreferences)
    .values({
      userId,
      lastAutoSyncAt: ranAt,
      updatedAt: ranAt,
    })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        lastAutoSyncAt: ranAt,
        updatedAt: ranAt,
      },
    });
}

export async function markUserAutoPruneRan(
  userId: string,
  ranAt = new Date()
): Promise<void> {
  await db
    .insert(userPreferences)
    .values({
      userId,
      lastAutoPruneAt: ranAt,
      updatedAt: ranAt,
    })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        lastAutoPruneAt: ranAt,
        updatedAt: ranAt,
      },
    });
}

/**
 * Legacy helper retained for compatibility; returns connected users whose
 * sync interval is enabled (> 0).
 */
export async function listUsersEligibleForPeriodicSync(): Promise<
  Array<{ userId: string; scope: ArenaTokenScope }>
> {
  const rows = await listUsersForAutopilotTick();
  return rows
    .filter((r) => r.syncIntervalMinutes > 0)
    .map((r) => ({ userId: r.userId, scope: r.scope }));
}

/**
 * Helper used by mutation routes to check whether a given block belongs to any
 * bidirectional channel owned by `actorUserId`.
 */
export async function isBlockInBidirectionalChannel(
  blockId: string,
  actorUserId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: channels.id })
    .from(connections)
    .innerJoin(channels, eq(connections.channelId, channels.id))
    .where(
      and(
        eq(connections.blockId, blockId),
        eq(channels.ownerId, actorUserId),
        eq(channels.bridgeSyncMode, "bidirectional"),
        ne(connections.syncState, "archived_local_only")
      )
    )
    .limit(1);

  return Boolean(row);
}

function formatWriteThroughReason(error: unknown): string {
  return sanitizeWriteThroughErrorReason(error);
}

function isArenaNotFoundError(error: unknown): boolean {
  if (error instanceof ArenaNotFoundError) return true;
  if (error instanceof ArenaApiError && error.status === 404) return true;
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 404
  ) {
    return true;
  }
  return false;
}

async function resolveInteractiveWriteClient(
  userId: string,
  clientOverride?: ArenaV3Client | null
): Promise<
  | { ok: true; client: ArenaV3Client }
  | { ok: false; hasWriteScope: boolean; reason: string }
> {
  if (clientOverride) {
    return { ok: true, client: clientOverride };
  }

  const [cred] = await db
    .select({
      scope: arenaCredentials.scope,
      accessTokenEnc: arenaCredentials.accessTokenEnc,
    })
    .from(arenaCredentials)
    .where(eq(arenaCredentials.userId, userId))
    .limit(1);

  if (!cred || !cred.accessTokenEnc) {
    return {
      ok: false,
      hasWriteScope: false,
      reason: "Are.na account not connected.",
    };
  }

  if (!canRunPushSyncForScope(cred.scope).allowed) {
    return {
      ok: false,
      hasWriteScope: false,
      reason: "Are.na token is read-only.",
    };
  }

  const resolved = await resolveArenaTokenForUser(userId);
  if (!resolved.token || resolved.scope !== "write") {
    return {
      ok: false,
      hasWriteScope: false,
      reason: "Write-scoped Are.na token unavailable.",
    };
  }

  return {
    ok: true,
    client: createArenaV3Client({
      resolved,
      mode: "interactive",
      timeoutMs: INTERACTIVE_WRITE_THROUGH_TIMEOUT_MS,
    }),
  };
}

/**
 * Immediate interactive write-through for `POST /api/connections`.
 * Calls `client.connections.create(..., { silent: true })` right away when both
 * remote IDs exist; otherwise falls back cleanly to `pending_push` / queue.
 */
export async function writeThroughConnectToArena(params: {
  userId: string;
  connectionId: string;
  channel: {
    id: string;
    title: string;
    bridgeSyncMode: BridgeSyncMode;
    arenaChannelId: number | null;
  };
  connectableId: number | null;
  connectableType: "Block" | "Channel";
  allowCollaboratorWrite?: boolean;
  clientOverride?: ArenaV3Client | null;
}): Promise<{
  feedback: ArenaSyncFeedback;
  needsQueue: boolean;
  arenaConnectionId: number | null;
}> {
  if (
    params.channel.bridgeSyncMode !== "bidirectional" &&
    !params.allowCollaboratorWrite
  ) {
    return {
      feedback: {
        status: "local_only",
        action: "connected",
        channelTitle: params.channel.title,
        reason: "Channel is set to local-only or pull mirror.",
      },
      needsQueue: false,
      arenaConnectionId: null,
    };
  }

  const clientResult = await resolveInteractiveWriteClient(
    params.userId,
    params.clientOverride
  );
  if (!clientResult.ok) {
    return {
      feedback: {
        status: "local_only",
        action: "connected",
        channelTitle: params.channel.title,
        reason: clientResult.reason,
      },
      needsQueue: false,
      arenaConnectionId: null,
    };
  }

  if (!params.channel.arenaChannelId || !params.connectableId) {
    return {
      feedback: {
        status: "queued",
        action: "connected",
        channelTitle: params.channel.title,
        reason: "Queued until remote block and channel exist on Are.na.",
      },
      needsQueue: true,
      arenaConnectionId: null,
    };
  }

  try {
    const connRes = await withArenaConnectionRetry(
      () =>
        clientResult.client.connections.create({
          connectable_id: params.connectableId!,
          connectable_type: params.connectableType,
          channel_ids: [params.channel.arenaChannelId!],
          silent: true,
        }),
      {
        lockKey: `${params.userId}:ch:${params.channel.arenaChannelId}`,
      }
    );
    const createdConn = connRes.data?.[0];
    const remoteConnId =
      typeof createdConn?.id === "number" ? createdConn.id : null;

    await db
      .update(connections)
      .set({
        syncState: "synced",
        ...(remoteConnId !== null ? { arenaConnectionId: remoteConnId } : {}),
      })
      .where(eq(connections.id, params.connectionId));

    await db
      .update(channels)
      .set({ lastSyncedAt: new Date() })
      .where(eq(channels.id, params.channel.id));

    return {
      feedback: {
        status: "synced",
        action: "connected",
        channelTitle: params.channel.title,
      },
      needsQueue: false,
      arenaConnectionId: remoteConnId,
    };
  } catch (error) {
    return {
      feedback: {
        status: "queued",
        action: "connected",
        channelTitle: params.channel.title,
        reason: formatWriteThroughReason(error),
      },
      needsQueue: true,
      arenaConnectionId: null,
    };
  }
}

/**
 * Immediate interactive write-through for `POST /api/bridge/connect` when
 * connecting an existing remote Are.na block into one or more owned channels.
 * Returns a map of `localChannelId -> arenaConnectionId` so the background
 * `bridge-block` worker marks those connections `"synced"` without re-pushing.
 */
export async function writeThroughBridgeConnectToArena(params: {
  userId: string;
  arenaBlockId: number;
  targetChannels: Array<{
    id: string;
    ownerId: string;
    title: string;
    bridgeSyncMode: BridgeSyncMode;
    arenaChannelId: number | null;
    canAddBlocks?: boolean;
  }>;
  clientOverride?: ArenaV3Client | null;
}): Promise<{
  feedback: ArenaSyncFeedback | null;
  preSyncedConnections: Record<string, number>;
}> {
  const ownedTargets = params.targetChannels.filter(
    (ch) => ch.ownerId === params.userId || ch.canAddBlocks === true
  );
  if (ownedTargets.length === 0) {
    return { feedback: null, preSyncedConnections: {} };
  }

  const bidirTargets = ownedTargets.filter(
    (ch) =>
      ch.bridgeSyncMode === "bidirectional" ||
      (ch.canAddBlocks === true && Boolean(ch.arenaChannelId))
  );
  const summaryTitle =
    bidirTargets.length === 1
      ? bidirTargets[0].title
      : bidirTargets.length > 1
        ? `${bidirTargets.length} channels`
        : ownedTargets.length === 1
          ? ownedTargets[0].title
          : undefined;

  if (bidirTargets.length === 0) {
    return {
      feedback: {
        status: "local_only",
        action: "connected",
        channelTitle: summaryTitle,
        reason: "Channel is set to local-only or pull mirror.",
      },
      preSyncedConnections: {},
    };
  }

  const clientResult = await resolveInteractiveWriteClient(
    params.userId,
    params.clientOverride
  );
  if (!clientResult.ok) {
    return {
      feedback: {
        status: "local_only",
        action: "connected",
        channelTitle: summaryTitle,
        reason: clientResult.reason,
      },
      preSyncedConnections: {},
    };
  }

  const bidirReady = bidirTargets.filter(
    (ch): ch is typeof ch & { arenaChannelId: number } =>
      ch.arenaChannelId !== null
  );
  const bidirUnmirroredCount = bidirTargets.length - bidirReady.length;

  if (bidirReady.length === 0) {
    return {
      feedback: {
        status: "queued",
        action: "connected",
        channelTitle: summaryTitle,
        reason: "Queued for background Are.na sync.",
      },
      preSyncedConnections: {},
    };
  }

  // Sort by ascending arenaChannelId for deterministic lock acquisition order
  // and execute one channel at a time under a per-channel mutex with deadlock
  // retry so multi-channel connects never trigger PG::TRDeadlockDetected.
  const sortedBidirReady = [...bidirReady].sort(
    (a, b) => a.arenaChannelId - b.arenaChannelId
  );

  const preSyncedConnections: Record<string, number> = {};
  const syncedLocalIds: string[] = [];
  let lastError: unknown = null;

  for (const ch of sortedBidirReady) {
    try {
      const connRes = await withArenaConnectionRetry(
        () =>
          clientResult.client.connections.create({
            connectable_id: params.arenaBlockId,
            connectable_type: "Block",
            channel_ids: [ch.arenaChannelId],
            silent: true,
          }),
        { lockKey: `${params.userId}:ch:${ch.arenaChannelId}` }
      );
      const createdItem = connRes.data?.[0];
      if (typeof createdItem?.id === "number") {
        preSyncedConnections[ch.id] = createdItem.id;
      }
      syncedLocalIds.push(ch.id);
    } catch (error) {
      lastError = error;
    }
  }

  if (syncedLocalIds.length > 0) {
    await db
      .update(channels)
      .set({ lastSyncedAt: new Date() })
      .where(inArray(channels.id, syncedLocalIds));
  }

  if (lastError !== null) {
    return {
      feedback: {
        status: "queued",
        action: "connected",
        channelTitle: summaryTitle,
        reason:
          syncedLocalIds.length > 0
            ? "Synced available channels; remaining queued for retry."
            : formatWriteThroughReason(lastError),
      },
      preSyncedConnections,
    };
  }

  if (bidirUnmirroredCount > 0) {
    return {
      feedback: {
        status: "queued",
        action: "connected",
        channelTitle: summaryTitle,
        reason: "Synced mirrored channels; remaining local channels queued.",
      },
      preSyncedConnections,
    };
  }

  return {
    feedback: {
      status: "synced",
      action: "connected",
      channelTitle: summaryTitle,
    },
    preSyncedConnections,
  };
}

/**
 * Immediate interactive write-through for `DELETE /api/connections`.
 * Calls `client.connections.delete(arenaConnectionId)` (treating HTTP 404 as
 * already disconnected) without ever breaking the local delete.
 */
export async function writeThroughDisconnectFromArena(params: {
  userId: string;
  bridgeSyncMode: BridgeSyncMode;
  arenaConnectionId: number | null;
  arenaChannelId?: number | null;
  syncState: SyncState;
  onlinePrunedAt: Date | null;
  channelTitle: string;
  clientOverride?: ArenaV3Client | null;
}): Promise<ArenaSyncFeedback> {
  if (params.bridgeSyncMode !== "bidirectional") {
    return {
      status: "local_only",
      action: "disconnected",
      channelTitle: params.channelTitle,
      reason: "Channel is set to local-only or pull mirror.",
    };
  }

  if (
    params.syncState === "archived_local_only" ||
    params.onlinePrunedAt !== null ||
    params.arenaConnectionId === null
  ) {
    return {
      status: "local_only",
      action: "disconnected",
      channelTitle: params.channelTitle,
      reason: "Connection was local-only or already archived.",
    };
  }

  const clientResult = await resolveInteractiveWriteClient(
    params.userId,
    params.clientOverride
  );
  if (!clientResult.ok) {
    return {
      status: "local_only",
      action: "disconnected",
      channelTitle: params.channelTitle,
      reason: clientResult.reason,
    };
  }

  try {
    const disconnectLockKey =
      params.arenaChannelId != null
        ? `${params.userId}:ch:${params.arenaChannelId}`
        : `${params.userId}:del:${params.arenaConnectionId}`;
    await withArenaConnectionRetry(
      () => clientResult.client.connections.delete(params.arenaConnectionId!),
      { lockKey: disconnectLockKey }
    );
    return {
      status: "synced",
      action: "disconnected",
      channelTitle: params.channelTitle,
    };
  } catch (error) {
    if (isArenaNotFoundError(error)) {
      return {
        status: "synced",
        action: "disconnected",
        channelTitle: params.channelTitle,
      };
    }
    return {
      status: "error",
      action: "disconnected",
      channelTitle: params.channelTitle,
      reason: formatWriteThroughReason(error),
    };
  }
}

/**
 * Immediate interactive write-through for `POST /api/blocks` when creating a
 * Text, Link, Media-URL, or nested Channel block inside an owned bidirectional
 * channel. Binary file uploads (`Image` / `Attachment`) and unmirrored channels
 * fall back cleanly to the background push queue.
 */
export async function writeThroughCreateBlockToArena(params: {
  userId: string;
  block: {
    id: string;
    type: "Image" | "Text" | "Link" | "Attachment" | "Media" | "Channel";
    title: string | null;
    descriptionMd: string | null;
    contentMd: string | null;
    sourceUrl: string | null;
    localFilePath: string | null;
    linkedChannelId: string | null;
    arenaSnapshotJson: Record<string, unknown> | null;
  };
  connectionId: string;
  channel: {
    id: string;
    title: string;
    bridgeSyncMode: BridgeSyncMode;
    arenaChannelId: number | null;
  };
  linkedArenaChannelId?: number | null;
  allowCollaboratorWrite?: boolean;
  clientOverride?: ArenaV3Client | null;
}): Promise<{
  feedback: ArenaSyncFeedback;
  needsQueue: boolean;
  arenaBlockId: number | null;
  arenaSourceUrl: string | null;
  arenaConnectionId: number | null;
  synced: boolean;
}> {
  if (
    params.channel.bridgeSyncMode !== "bidirectional" &&
    !params.allowCollaboratorWrite
  ) {
    return {
      feedback: {
        status: "local_only",
        action: "created",
        channelTitle: params.channel.title,
        reason: "Channel is set to local-only or pull mirror.",
      },
      needsQueue: false,
      arenaBlockId: null,
      arenaSourceUrl: null,
      arenaConnectionId: null,
      synced: false,
    };
  }

  const clientResult = await resolveInteractiveWriteClient(
    params.userId,
    params.clientOverride
  );
  if (!clientResult.ok) {
    return {
      feedback: {
        status: "local_only",
        action: "created",
        channelTitle: params.channel.title,
        reason: clientResult.reason,
      },
      needsQueue: false,
      arenaBlockId: null,
      arenaSourceUrl: null,
      arenaConnectionId: null,
      synced: false,
    };
  }

  if (!params.channel.arenaChannelId) {
    return {
      feedback: {
        status: "queued",
        action: "created",
        channelTitle: params.channel.title,
        reason: "Channel is queued for initial Are.na sync.",
      },
      needsQueue: true,
      arenaBlockId: null,
      arenaSourceUrl: null,
      arenaConnectionId: null,
      synced: false,
    };
  }

  // File uploads use presigned S3 in the background worker so UI creation stays instant
  if (
    params.block.localFilePath &&
    (params.block.type === "Image" || params.block.type === "Attachment")
  ) {
    return {
      feedback: {
        status: "queued",
        action: "created",
        channelTitle: params.channel.title,
        reason: "Uploading media to Are.na in background.",
      },
      needsQueue: true,
      arenaBlockId: null,
      arenaSourceUrl: null,
      arenaConnectionId: null,
      synced: false,
    };
  }

  try {
    if (params.block.type === "Channel") {
      if (!params.linkedArenaChannelId) {
        return {
          feedback: {
            status: "queued",
            action: "created",
            channelTitle: params.channel.title,
            reason: "Linked channel is queued for Are.na sync.",
          },
          needsQueue: true,
          arenaBlockId: null,
          arenaSourceUrl: null,
          arenaConnectionId: null,
          synced: false,
        };
      }

      const connRes = await withArenaConnectionRetry(
        () =>
          clientResult.client.connections.create({
            connectable_id: params.linkedArenaChannelId!,
            connectable_type: "Channel",
            channel_ids: [params.channel.arenaChannelId!],
            silent: true,
          }),
        { lockKey: `${params.userId}:ch:${params.channel.arenaChannelId}` }
      );
      const remoteConnId =
        typeof connRes.data?.[0]?.id === "number" ? connRes.data[0].id : null;

      await db
        .update(blocks)
        .set({ syncState: "synced" })
        .where(eq(blocks.id, params.block.id));
      await db
        .update(connections)
        .set({
          syncState: "synced",
          ...(remoteConnId !== null ? { arenaConnectionId: remoteConnId } : {}),
        })
        .where(eq(connections.id, params.connectionId));
      await db
        .update(channels)
        .set({ lastSyncedAt: new Date() })
        .where(eq(channels.id, params.channel.id));

      return {
        feedback: {
          status: "synced",
          action: "created",
          channelTitle: params.channel.title,
        },
        needsQueue: false,
        arenaBlockId: null,
        arenaSourceUrl: null,
        arenaConnectionId: remoteConnId,
        synced: true,
      };
    }

    let createdRemote: ArenaBlock | null = null;
    const channelLockKey = `${params.userId}:ch:${params.channel.arenaChannelId}`;
    if (
      params.block.sourceUrl &&
      (params.block.type === "Link" || params.block.type === "Media")
    ) {
      createdRemote = await withArenaConnectionRetry(
        () =>
          clientResult.client.blocks.create({
            value: params.block.sourceUrl!,
            ...(params.block.title ? { title: params.block.title } : {}),
            ...(params.block.descriptionMd
              ? { description: params.block.descriptionMd }
              : {}),
            original_source_url: params.block.sourceUrl!,
            channels: [{ id: params.channel.arenaChannelId! }],
            silent: true,
          }),
        { lockKey: channelLockKey }
      );
    } else {
      const textValue = (
        params.block.contentMd ||
        params.block.descriptionMd ||
        params.block.title ||
        ""
      ).trim();
      if (!textValue) {
        return {
          feedback: {
            status: "queued",
            action: "created",
            channelTitle: params.channel.title,
            reason: "Queued for background Are.na sync.",
          },
          needsQueue: true,
          arenaBlockId: null,
          arenaSourceUrl: null,
          arenaConnectionId: null,
          synced: false,
        };
      }
      createdRemote = await withArenaConnectionRetry(
        () =>
          clientResult.client.blocks.create({
            value: textValue,
            ...(params.block.title ? { title: params.block.title } : {}),
            ...(params.block.descriptionMd
              ? { description: params.block.descriptionMd }
              : {}),
            channels: [{ id: params.channel.arenaChannelId! }],
            silent: true,
          }),
        { lockKey: channelLockKey }
      );
    }

    const remoteConnId =
      typeof createdRemote.connection?.id === "number"
        ? createdRemote.connection.id
        : null;
    const arenaSourceUrl = buildArenaBlockUrl(createdRemote.id);
    const now = new Date();
    const baseline: SyncBaselineSnapshot = {
      title: params.block.title,
      descriptionMd: params.block.descriptionMd,
      contentMd: params.block.contentMd,
      remoteUpdatedAt: createdRemote.updated_at ?? now.toISOString(),
    };

    await db
      .update(blocks)
      .set({
        arenaBlockId: createdRemote.id,
        arenaSourceUrl,
        syncState: "synced",
        arenaSnapshotJson: {
          ...(params.block.arenaSnapshotJson ?? {}),
          id: createdRemote.id,
          type: createdRemote.type,
          updated_at: createdRemote.updated_at,
          syncBaseline: baseline,
        },
      })
      .where(eq(blocks.id, params.block.id));

    await db
      .update(connections)
      .set({
        syncState: "synced",
        ...(remoteConnId !== null ? { arenaConnectionId: remoteConnId } : {}),
      })
      .where(eq(connections.id, params.connectionId));

    await db
      .update(channels)
      .set({ lastSyncedAt: now })
      .where(eq(channels.id, params.channel.id));

    return {
      feedback: {
        status: "synced",
        action: "created",
        channelTitle: params.channel.title,
      },
      needsQueue: false,
      arenaBlockId: createdRemote.id,
      arenaSourceUrl,
      arenaConnectionId: remoteConnId,
      synced: true,
    };
  } catch (error) {
    return {
      feedback: {
        status: "queued",
        action: "created",
        channelTitle: params.channel.title,
        reason: formatWriteThroughReason(error),
      },
      needsQueue: true,
      arenaBlockId: null,
      arenaSourceUrl: null,
      arenaConnectionId: null,
      synced: false,
    };
  }
}

/**
 * Immediate interactive write-through for `PATCH /api/blocks/[id]`.
 */
export async function writeThroughUpdateBlockToArena(params: {
  userId: string;
  block: {
    id: string;
    type: "Image" | "Text" | "Link" | "Attachment" | "Media" | "Channel";
    arenaBlockId: number | null;
    title: string | null;
    descriptionMd: string | null;
    contentMd: string | null;
    altText: string | null;
    arenaSnapshotJson: Record<string, unknown> | null;
  };
  inBidirectional: boolean;
  clientOverride?: ArenaV3Client | null;
}): Promise<{ feedback: ArenaSyncFeedback; needsQueue: boolean }> {
  if (!params.inBidirectional) {
    return {
      feedback: {
        status: "local_only",
        action: "updated",
        reason: "Block is not in a bidirectional Are.na channel.",
      },
      needsQueue: false,
    };
  }

  const clientResult = await resolveInteractiveWriteClient(
    params.userId,
    params.clientOverride
  );
  if (!clientResult.ok) {
    return {
      feedback: {
        status: "local_only",
        action: "updated",
        reason: clientResult.reason,
      },
      needsQueue: false,
    };
  }

  if (!params.block.arenaBlockId) {
    return {
      feedback: {
        status: "queued",
        action: "updated",
        reason: "Block is queued for initial Are.na upload.",
      },
      needsQueue: true,
    };
  }

  try {
    const updatedRemote = await clientResult.client.blocks.update(
      params.block.arenaBlockId,
      {
        ...(params.block.title !== null ? { title: params.block.title } : {}),
        ...(params.block.descriptionMd !== null
          ? { description: params.block.descriptionMd }
          : {}),
        ...(params.block.type === "Text" && params.block.contentMd !== null
          ? { content: params.block.contentMd }
          : {}),
        ...(params.block.altText !== null
          ? { alt_text: params.block.altText }
          : {}),
      }
    );

    const baseline: SyncBaselineSnapshot = {
      title: params.block.title,
      descriptionMd: params.block.descriptionMd,
      contentMd: params.block.contentMd,
      remoteUpdatedAt: updatedRemote.updated_at ?? new Date().toISOString(),
    };

    await db
      .update(blocks)
      .set({
        syncState: "synced",
        arenaSnapshotJson: {
          ...(params.block.arenaSnapshotJson ?? {}),
          updated_at: updatedRemote.updated_at,
          syncBaseline: baseline,
        },
      })
      .where(eq(blocks.id, params.block.id));

    return {
      feedback: {
        status: "synced",
        action: "updated",
      },
      needsQueue: false,
    };
  } catch (error) {
    return {
      feedback: {
        status: "queued",
        action: "updated",
        reason: formatWriteThroughReason(error),
      },
      needsQueue: true,
    };
  }
}

/**
 * Immediate interactive write-through for `PATCH /api/channels/[slug]`.
 */
export async function writeThroughUpdateChannelToArena(params: {
  userId: string;
  channel: {
    id: string;
    title: string;
    descriptionMd: string | null;
    visibility: ChannelVisibility;
    bridgeSyncMode: BridgeSyncMode;
    arenaChannelId: number | null;
  };
  clientOverride?: ArenaV3Client | null;
}): Promise<{ feedback: ArenaSyncFeedback; needsQueue: boolean }> {
  if (params.channel.bridgeSyncMode !== "bidirectional") {
    return {
      feedback: {
        status: "local_only",
        action: "updated",
        channelTitle: params.channel.title,
        reason: "Channel is set to local-only or pull mirror.",
      },
      needsQueue: false,
    };
  }

  const clientResult = await resolveInteractiveWriteClient(
    params.userId,
    params.clientOverride
  );
  if (!clientResult.ok) {
    return {
      feedback: {
        status: "local_only",
        action: "updated",
        channelTitle: params.channel.title,
        reason: clientResult.reason,
      },
      needsQueue: false,
    };
  }

  if (!params.channel.arenaChannelId) {
    return {
      feedback: {
        status: "queued",
        action: "updated",
        channelTitle: params.channel.title,
        reason: "Channel is queued for initial Are.na sync.",
      },
      needsQueue: true,
    };
  }

  try {
    await clientResult.client.channels.update(params.channel.arenaChannelId, {
      title: params.channel.title,
      visibility: mapLocalVisibilityToArena(params.channel.visibility),
      ...(params.channel.descriptionMd !== null
        ? { description: params.channel.descriptionMd }
        : {}),
    });

    await db
      .update(channels)
      .set({ lastSyncedAt: new Date() })
      .where(eq(channels.id, params.channel.id));

    return {
      feedback: {
        status: "synced",
        action: "updated",
        channelTitle: params.channel.title,
      },
      needsQueue: false,
    };
  } catch (error) {
    return {
      feedback: {
        status: "queued",
        action: "updated",
        channelTitle: params.channel.title,
        reason: formatWriteThroughReason(error),
      },
      needsQueue: true,
    };
  }
}

/**
 * Lightweight metadata-only reconciliation of collaborative channels for a
 * connected local owner. Discovers collaborative & group-owned channels across
 * Are.na v3 (`users.contents`, `search(scope="my")`, `users.groups -> groups.contents`),
 * upserts `channel_collaborators` grants for already-mirrored channels, and
 * registers any newly discovered collaborative channels under their true owner
 * so they appear immediately in the user's Profile Channels tab.
 *
 * Worker-safe: zero `next/*` or `server-only` imports.
 */
export interface ReconciledCollaborativeChannelTarget {
  id: string;
  slug: string;
  arenaSlug: string;
  arenaChannelId: number;
  isNew: boolean;
}

export async function reconcileOwnerCollaborativeChannelsFromArena(params: {
  userId: string;
  arenaUsername: string;
  myArenaUserId?: number | null;
  client: ArenaV3Client;
}): Promise<{
  discoveredCount: number;
  reconciledCollaborators: number;
  newlyRegisteredChannels: ReconciledCollaborativeChannelTarget[];
}> {
  const discovered = await discoverArenaUserProfileChannels<ArenaChannel>(
    params.client,
    params.arenaUsername,
    {
      per: 50,
      maxUserPages: 4,
      maxSearchPages: 4,
      maxGroups: 20,
      maxGroupPages: 3,
      pageDelayMs: 0,
    }
  );

  if (discovered.channels.length === 0) {
    return {
      discoveredCount: 0,
      reconciledCollaborators: 0,
      newlyRegisteredChannels: [],
    };
  }

  const authorCache = new Map<string, string>();
  const now = new Date();
  let reconciledCollaborators = 0;
  const newlyRegisteredChannels: ReconciledCollaborativeChannelTarget[] = [];

  for (const remoteChannel of discovered.channels) {
    const rec = remoteChannel as unknown as {
      owner?: {
        id?: number;
        type?: string | null;
        name?: string | null;
        slug?: string | null;
        username?: string | null;
      };
      user?: {
        id?: number;
        type?: string | null;
        name?: string | null;
        slug?: string | null;
        username?: string | null;
      };
    };
    const embeddedOwner = rec.owner ?? rec.user ?? null;
    const channelOwnerId = await upsertRemoteAuthorCached(
      embeddedOwner,
      params.userId,
      params.myArenaUserId,
      { myArenaSlug: params.arenaUsername },
      authorCache
    );

    // Only external/group-owned channels returned in the user's profile/my/groups
    // footprint are collaborative channels (owned channels already match owner_id).
    if (channelOwnerId === params.userId) {
      continue;
    }

    const [existingChannel] = await db
      .select()
      .from(channels)
      .where(eq(channels.arenaChannelId, remoteChannel.id))
      .limit(1);

    let localChannelId = existingChannel?.id ?? null;
    let localChannelSlug = existingChannel?.slug ?? null;
    let insertedNewChannel = false;

    if (!localChannelId) {
      const canonicalTimes = resolveCanonicalChannelTimestamps({
        remoteCreatedAt: remoteChannel.created_at,
        remoteUpdatedAt: remoteChannel.updated_at,
        existingCreatedAt: null,
        existingUpdatedAt: null,
        fallbackNow: now,
      });
      const uniqueSlug = await ensureUniqueChannelSlug(remoteChannel.slug);
      const [created] = await db
        .insert(channels)
        .values({
          ownerId: channelOwnerId,
          slug: uniqueSlug,
          title: remoteChannel.title,
          descriptionMd: remoteChannel.description?.markdown ?? null,
          visibility: mapArenaVisibility(remoteChannel.visibility),
          arenaChannelId: remoteChannel.id,
          arenaSlug: remoteChannel.slug,
          bridgeSyncMode: "pull_mirror",
          positionOrderVersion: CANONICAL_POSITION_ORDER_VERSION,
          localAddedAt: now,
          createdAt: canonicalTimes.createdAt,
          updatedAt: canonicalTimes.updatedAt,
        })
        .onConflictDoNothing()
        .returning({ id: channels.id, slug: channels.slug });

      if (created?.id) {
        localChannelId = created.id;
        localChannelSlug = created.slug;
        insertedNewChannel = true;
      } else {
        const [reloaded] = await db
          .select({ id: channels.id, slug: channels.slug })
          .from(channels)
          .where(eq(channels.arenaChannelId, remoteChannel.id))
          .limit(1);
        localChannelId = reloaded?.id ?? null;
        localChannelSlug = reloaded?.slug ?? null;
      }
    } else if (existingChannel && existingChannel.ownerId === params.userId) {
      // Repair misattributed owner on legacy mirrored collaborative channels
      await db
        .update(channels)
        .set({ ownerId: channelOwnerId })
        .where(eq(channels.id, existingChannel.id));
    }

    if (localChannelId) {
      await upsertChannelCollaborator({
        channelId: localChannelId,
        userId: params.userId,
        canAddBlocks: detectArenaRemoteCollaboratorCanAdd(
          remoteChannel as unknown as Parameters<
            typeof detectArenaRemoteCollaboratorCanAdd
          >[0],
          { fromUserProfileContents: true }
        ),
        source: "arena_profile_reconcile",
      });
      reconciledCollaborators += 1;

      const needsInitialBlockSync =
        insertedNewChannel ||
        (existingChannel != null &&
          existingChannel.lastSyncedAt === null &&
          existingChannel.bridgeSyncMode !== "none");
      if (needsInitialBlockSync && localChannelSlug) {
        newlyRegisteredChannels.push({
          id: localChannelId,
          slug: localChannelSlug,
          arenaSlug: remoteChannel.slug,
          arenaChannelId: remoteChannel.id,
          isNew: insertedNewChannel,
        });
      }
    }
  }

  return {
    discoveredCount: discovered.channels.length,
    reconciledCollaborators,
    newlyRegisteredChannels,
  };
}

const MAX_GROUP_MIRROR_PAGES = 10;
const GROUP_MIRROR_CHANNEL_CONCURRENCY = 2;

export function normalizeArenaGroupInput(raw: string | number): string {
  const str = String(raw ?? "").trim();
  if (!str) return "";
  const stripped =
    str
      .replace(/^https?:\/\/(?:www\.)?are\.na\/groups?\//i, "")
      .replace(/^https?:\/\/(?:www\.)?are\.na\//i, "")
      .replace(/^\/+/, "")
      .replace(/^groups?\//i, "")
      .split(/[?#]/)[0]
      ?.replace(/^\/+|\/+$/g, "") ?? "";
  return stripped || "";
}

export interface MirrorRemoteGroupResult {
  groupId: string;
  arenaGroupId: number;
  slug: string;
  name: string;
  descriptionMd: string | null;
  avatarPath: string | null;
  ownerSlug: string | null;
  ownerName: string | null;
  memberCount: number;
  mirroredChannels: number;
  totalChannels: number;
  bridgeSyncMode: "pull_mirror" | "none";
  syncedAt: string;
}

/**
 * Mirrors an Are.na Group locally (Pass 80):
 * 1. Fetches group metadata + paginated channel list (up to 10 pages / 500 channels).
 * 2. Mirrors the group avatar into local content-addressed media storage.
 * 3. Upserts `mirrored_groups` metadata.
 * 4. Delegates every channel in the group (bounded concurrency = 2) to the
 *    existing `syncArenaChannel()` pipeline so SHA-256 media, LQIP blur previews,
 *    dedupe, and collaborator grants are 100% shared without duplication.
 * 5. Links each mirrored channel in `mirrored_group_channels`.
 *
 * Worker-safe: zero `next/*` or `server-only` imports.
 */
export async function mirrorRemoteGroup(params: {
  userId: string;
  groupSlugOrId: string | number;
  syncMode?: "pull_mirror" | "none";
  bypassCache?: boolean;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
  clientOverride?: ArenaV3Client;
}): Promise<MirrorRemoteGroupResult> {
  const syncMode: "pull_mirror" | "none" =
    params.syncMode === "none" ? "none" : "pull_mirror";
  const normalizedRef = normalizeArenaGroupInput(params.groupSlugOrId);
  if (!normalizedRef) {
    throw new Error("Provide a valid Are.na group slug, URL, or ID.");
  }

  const resolved = await resolveArenaTokenForUser(params.userId);
  const client =
    params.clientOverride ??
    createArenaV3Client({
      resolved,
      bypassCache: params.bypassCache ?? true,
    });

  await params.onProgress?.({
    phase: "fetching-group",
    processed: 0,
    total: 0,
    percent: 5,
    message: `Fetching Are.na group "${normalizedRef}"…`,
  });

  const remoteGroup = await client.groups.get(normalizedRef);
  const groupSlug = remoteGroup.slug || String(remoteGroup.id);
  const groupName = remoteGroup.name || groupSlug;
  const descriptionMd =
    remoteGroup.description?.markdown?.trim() ||
    remoteGroup.description?.plain?.trim() ||
    null;
  const ownerSlug = remoteGroup.user?.slug || null;
  const ownerName = remoteGroup.user?.name || ownerSlug;
  const memberCount = remoteGroup.counts?.users ?? 0;

  // Paginate remote group channels up to MAX_GROUP_MIRROR_PAGES (500 channels)
  const remoteChannels: ArenaChannel[] = [];
  const seenChannelIds = new Set<number>();
  let paginationComplete = true;

  for (let page = 1; page <= MAX_GROUP_MIRROR_PAGES; page += 1) {
    try {
      const contentsRes = await client.groups.contents(groupSlug, {
        type: "Channel",
        page,
        per: 50,
      });
      const items = contentsRes.data ?? [];
      for (const item of items) {
        if (
          item &&
          typeof item === "object" &&
          (item as { type?: unknown }).type === "Channel"
        ) {
          const ch = item as ArenaChannel;
          if (typeof ch.id === "number" && !seenChannelIds.has(ch.id)) {
            seenChannelIds.add(ch.id);
            remoteChannels.push(ch);
          }
        }
      }
      if (!contentsRes.meta?.has_more_pages || items.length === 0) {
        break;
      }
      if (page === MAX_GROUP_MIRROR_PAGES) {
        paginationComplete = false;
      }
      if (PULL_PAGE_PACING_MS > 0) {
        await sleep(PULL_PAGE_PACING_MS);
      }
    } catch (err) {
      paginationComplete = false;
      if (page === 1) {
        throw err;
      }
      break;
    }
  }

  const totalChannels = Math.max(
    remoteGroup.counts?.channels ?? 0,
    remoteChannels.length
  );

  // Mirror group avatar locally via SSRF-safe helper
  const [existingGroup] = await db
    .select()
    .from(mirroredGroups)
    .where(
      and(
        eq(mirroredGroups.userId, params.userId),
        eq(mirroredGroups.arenaGroupId, remoteGroup.id)
      )
    )
    .limit(1);

  let avatarPath: string | null = existingGroup?.avatarPath ?? null;
  if (typeof remoteGroup.avatar === "string" && remoteGroup.avatar.trim()) {
    const mirroredAvatar = await mirrorArenaAvatarToLocal(remoteGroup.avatar);
    if (mirroredAvatar) {
      avatarPath = mirroredAvatar;
      invalidateMediaAuthCache(mirroredAvatar);
    }
  }

  const now = new Date();
  const [upsertedGroup] = await db
    .insert(mirroredGroups)
    .values({
      userId: params.userId,
      arenaGroupId: remoteGroup.id,
      slug: groupSlug,
      name: groupName,
      descriptionMd,
      avatarPath,
      ownerSlug,
      ownerName,
      memberCount,
      channelCount: totalChannels,
      bridgeSyncMode: syncMode,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [mirroredGroups.userId, mirroredGroups.arenaGroupId],
      set: {
        slug: groupSlug,
        name: groupName,
        descriptionMd,
        avatarPath,
        ownerSlug,
        ownerName,
        memberCount,
        channelCount: totalChannels,
        bridgeSyncMode: syncMode,
        lastSyncedAt: now,
        updatedAt: now,
      },
    })
    .returning();

  const mirroredGroupId = upsertedGroup.id;

  // Delegate each channel in the group to the existing channel mirror pipeline
  // with bounded concurrency = 2
  const syncedLocalChannelIds = new Set<string>();
  let processed = 0;

  if (remoteChannels.length > 0) {
    let cursor = 0;
    const workerCount = Math.min(
      GROUP_MIRROR_CHANNEL_CONCURRENCY,
      remoteChannels.length
    );

    const runChannelWorker = async () => {
      while (true) {
        const currentIndex = cursor;
        cursor += 1;
        if (currentIndex >= remoteChannels.length) break;

        const remoteCh = remoteChannels[currentIndex];
        const channelInput = remoteCh.slug || String(remoteCh.id);

        try {
          const channelRes = await syncArenaChannel({
            channelInput,
            syncMode: "pull_mirror",
            actorUserId: params.userId,
            bypassCache: params.bypassCache ?? true,
          });
          if (channelRes.localChannelId) {
            syncedLocalChannelIds.add(channelRes.localChannelId);
            await db
              .insert(mirroredGroupChannels)
              .values({
                mirroredGroupId,
                channelId: channelRes.localChannelId,
              })
              .onConflictDoNothing();
          }
        } catch (err) {
          console.warn(
            `[sync-engine:mirror-group] Failed to mirror channel "${channelInput}" in group "${groupSlug}":`,
            err instanceof Error ? err.message : String(err)
          );
        } finally {
          processed += 1;
          await params.onProgress?.({
            phase: "mirroring-group-channels",
            processed,
            total: remoteChannels.length,
            percent: Math.min(
              95,
              Math.round((processed / remoteChannels.length) * 85) + 10
            ),
            message: `Mirrored ${syncedLocalChannelIds.size}/${remoteChannels.length} channels in “${groupName}”…`,
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: workerCount }, () => runChannelWorker())
    );
  }

  // Prune stale group-channel links only when full pagination succeeded
  if (paginationComplete) {
    const existingLinks = await db
      .select({ channelId: mirroredGroupChannels.channelId })
      .from(mirroredGroupChannels)
      .where(eq(mirroredGroupChannels.mirroredGroupId, mirroredGroupId));

    const staleChannelIds = existingLinks
      .map((row) => row.channelId)
      .filter((chId) => !syncedLocalChannelIds.has(chId));

    if (staleChannelIds.length > 0 && syncedLocalChannelIds.size > 0) {
      await db
        .delete(mirroredGroupChannels)
        .where(
          and(
            eq(mirroredGroupChannels.mirroredGroupId, mirroredGroupId),
            inArray(mirroredGroupChannels.channelId, staleChannelIds)
          )
        );
    }
  }

  const finishedAt = new Date();
  await db
    .update(mirroredGroups)
    .set({
      lastSyncedAt: finishedAt,
      updatedAt: finishedAt,
      channelCount: totalChannels,
    })
    .where(eq(mirroredGroups.id, mirroredGroupId));

  const [finalCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(mirroredGroupChannels)
    .where(eq(mirroredGroupChannels.mirroredGroupId, mirroredGroupId));

  const mirroredChannels = Number(finalCountRow?.count ?? syncedLocalChannelIds.size);

  await params.onProgress?.({
    phase: "completed",
    processed: remoteChannels.length,
    total: remoteChannels.length,
    percent: 100,
    message: `Mirrored “${groupName}” (${mirroredChannels}/${totalChannels} channels).`,
  });

  return {
    groupId: mirroredGroupId,
    arenaGroupId: remoteGroup.id,
    slug: groupSlug,
    name: groupName,
    descriptionMd,
    avatarPath,
    ownerSlug,
    ownerName,
    memberCount,
    mirroredChannels,
    totalChannels,
    bridgeSyncMode: syncMode,
    syncedAt: finishedAt.toISOString(),
  };
}

/**
 * Refreshes all active (`bridgeSyncMode === "pull_mirror"`) mirrored Are.na
 * groups for a user during Autopilot periodic sync ticks.
 * Worker-safe: zero `next/*` or `server-only` imports.
 */
export async function refreshMirroredGroupsForUser(params: {
  userId: string;
  bypassCache?: boolean;
}): Promise<{ groupsRefreshed: number; channelsMirrored: number }> {
  const activeGroups = await db
    .select({
      id: mirroredGroups.id,
      slug: mirroredGroups.slug,
      arenaGroupId: mirroredGroups.arenaGroupId,
    })
    .from(mirroredGroups)
    .where(
      and(
        eq(mirroredGroups.userId, params.userId),
        eq(mirroredGroups.bridgeSyncMode, "pull_mirror")
      )
    )
    .orderBy(asc(mirroredGroups.lastSyncedAt));

  if (activeGroups.length === 0) {
    return { groupsRefreshed: 0, channelsMirrored: 0 };
  }

  let groupsRefreshed = 0;
  let channelsMirrored = 0;

  for (const grp of activeGroups) {
    try {
      const res = await mirrorRemoteGroup({
        userId: params.userId,
        groupSlugOrId: grp.slug || grp.arenaGroupId,
        syncMode: "pull_mirror",
        bypassCache: params.bypassCache ?? true,
      });
      groupsRefreshed += 1;
      channelsMirrored += res.mirroredChannels;
    } catch (err) {
      console.warn(
        `[sync-engine:autopilot] Failed to refresh mirrored group "${grp.slug}":`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return { groupsRefreshed, channelsMirrored };
}

