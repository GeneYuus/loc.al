import { and, eq, isNotNull, or } from "drizzle-orm";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  connections,
  users,
} from "@/db/schema";
import { slugifyTitle } from "@/lib/db-bootstrap";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { repairDemoSyncedOwnership } from "@/lib/demo-store";
import type { OwnershipRepairResult } from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("ownership-repair must never be imported in client code.");
}

interface EmbeddedRemoteUser {
  id?: number | null;
  slug?: string | null;
  username?: string | null;
  name?: string | null;
}

function extractEmbeddedUser(
  snapshot: Record<string, unknown> | null | undefined,
  keys: readonly string[]
): EmbeddedRemoteUser | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  for (const key of keys) {
    const raw = snapshot[key];
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>;
      const id =
        typeof rec.id === "number" && Number.isFinite(rec.id) ? rec.id : null;
      const slug = typeof rec.slug === "string" ? rec.slug.trim() : null;
      const username =
        typeof rec.username === "string" ? rec.username.trim() : null;
      const name = typeof rec.name === "string" ? rec.name.trim() : null;
      if (id !== null || slug || username || name) {
        return { id, slug, username, name };
      }
    }
  }
  return null;
}

function isSameAsConnectedOwner(
  embedded: EmbeddedRemoteUser,
  ownerContext: {
    localUsername: string;
    myArenaUserId: number | null;
    myArenaUsername: string | null;
  }
): boolean {
  if (
    embedded.id !== null &&
    embedded.id !== undefined &&
    ownerContext.myArenaUserId !== null
  ) {
    return embedded.id === ownerContext.myArenaUserId;
  }

  const candidateSlug = (embedded.slug || embedded.username || "")
    .trim()
    .toLowerCase();
  if (!candidateSlug) {
    return false;
  }

  if (
    ownerContext.myArenaUsername &&
    candidateSlug === ownerContext.myArenaUsername.trim().toLowerCase()
  ) {
    return true;
  }

  if (
    !ownerContext.myArenaUsername &&
    candidateSlug === ownerContext.localUsername.trim().toLowerCase()
  ) {
    return true;
  }

  return false;
}

async function upsertRemoteUserRecord(
  embedded: EmbeddedRemoteUser
): Promise<{ userId: string; created: boolean } | null> {
  if (embedded.id !== null && embedded.id !== undefined) {
    const [existingByArenaId] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.arenaUserId, embedded.id))
      .limit(1);
    if (existingByArenaId) {
      return { userId: existingByArenaId.id, created: false };
    }
  }

  const rawBase =
    embedded.username ||
    embedded.slug ||
    embedded.name ||
    (embedded.id ? `arena-${embedded.id}` : "");
  if (!rawBase) return null;

  const baseUsername = slugifyTitle(rawBase);

  const [existingByUsername] = await db
    .select({
      id: users.id,
      isLocalOwner: users.isLocalOwner,
      arenaUserId: users.arenaUserId,
    })
    .from(users)
    .where(eq(users.username, baseUsername))
    .limit(1);

  if (existingByUsername && !existingByUsername.isLocalOwner) {
    if (
      embedded.id !== null &&
      embedded.id !== undefined &&
      !existingByUsername.arenaUserId
    ) {
      await db
        .update(users)
        .set({ arenaUserId: embedded.id })
        .where(eq(users.id, existingByUsername.id))
        .catch(() => undefined);
    }
    return { userId: existingByUsername.id, created: false };
  }

  const safeUsername = existingByUsername
    ? `${baseUsername}-arena-${embedded.id ?? Date.now().toString(36)}`
    : baseUsername;

  const [inserted] = await db
    .insert(users)
    .values({
      username: safeUsername,
      fullName: embedded.name || embedded.slug || null,
      isLocalOwner: false,
      role: "member",
      arenaUserId: embedded.id ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });

  if (inserted) {
    return { userId: inserted.id, created: true };
  }

  if (embedded.id !== null && embedded.id !== undefined) {
    const [reloaded] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.arenaUserId, embedded.id))
      .limit(1);
    if (reloaded) {
      return { userId: reloaded.id, created: false };
    }
  }

  const [reloadedByName] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, safeUsername))
    .limit(1);

  return reloadedByName ? { userId: reloadedByName.id, created: false } : null;
}

/**
 * Idempotent PostgreSQL ownership repair for synced Are.na blocks & channels.
 * Scans any synced records currently owned by `userId` whose embedded Are.na
 * author/owner metadata clearly identifies a different Are.na user, upserts
 * dedicated `users` rows (`isLocalOwner = false`), and re-parents them.
 */
export async function repairSyncedOwnershipForUser(params: {
  userId: string;
  myArenaUserId?: number | null;
  myArenaUsername?: string | null;
}): Promise<OwnershipRepairResult> {
  const [ownerRow] = await db
    .select({ id: users.id, username: users.username, arenaUserId: users.arenaUserId })
    .from(users)
    .where(eq(users.id, params.userId))
    .limit(1);

  if (!ownerRow) {
    return { channelsRepaired: 0, blocksRepaired: 0, remoteUsersCreated: 0 };
  }

  const [credRow] = await db
    .select({
      arenaUserId: arenaCredentials.arenaUserId,
      arenaUsername: arenaCredentials.arenaUsername,
    })
    .from(arenaCredentials)
    .where(eq(arenaCredentials.userId, params.userId))
    .limit(1);

  const ownerContext = {
    localUsername: ownerRow.username,
    myArenaUserId:
      params.myArenaUserId ?? credRow?.arenaUserId ?? ownerRow.arenaUserId ?? null,
    myArenaUsername: params.myArenaUsername ?? credRow?.arenaUsername ?? null,
  };

  let channelsRepaired = 0;
  let blocksRepaired = 0;
  let remoteUsersCreated = 0;

  // 1. Repair misattributed bridged/synced blocks currently pointing to userId
  const candidateBlocks = await db
    .select({
      id: blocks.id,
      arenaSnapshotJson: blocks.arenaSnapshotJson,
    })
    .from(blocks)
    .where(
      and(
        eq(blocks.authorId, params.userId),
        or(eq(blocks.origin, "arena_bridged"), isNotNull(blocks.arenaBlockId))
      )
    );

  for (const row of candidateBlocks) {
    const embeddedAuthor = extractEmbeddedUser(row.arenaSnapshotJson, [
      "user",
      "author",
    ]);
    if (embeddedAuthor) {
      if (isSameAsConnectedOwner(embeddedAuthor, ownerContext)) continue;

      const remote = await upsertRemoteUserRecord(embeddedAuthor);
      if (!remote || remote.userId === params.userId) continue;
      if (remote.created) remoteUsersCreated += 1;

      await db
        .update(blocks)
        .set({ authorId: remote.userId })
        .where(eq(blocks.id, row.id));
      blocksRepaired += 1;
      continue;
    }

    // Fallback repair: if a bridged block lacks embedded author metadata and lives
    // exclusively inside external mirrored channels, re-parent it to the external channel owner.
    const parentChannels = await db
      .select({ ownerId: channels.ownerId })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .where(eq(connections.blockId, row.id));

    if (
      parentChannels.length > 0 &&
      parentChannels.every((c) => c.ownerId !== params.userId)
    ) {
      const externalOwnerId = parentChannels[0].ownerId;
      await db
        .update(blocks)
        .set({ authorId: externalOwnerId })
        .where(eq(blocks.id, row.id));
      blocksRepaired += 1;
    }
  }

  // 2. Repair misattributed mirrored channels whose embedded owner metadata (if captured
  // in any child block snapshot or channel metadata) belongs to another Are.na user.
  const candidateChannels = await db
    .select({
      id: channels.id,
      arenaChannelId: channels.arenaChannelId,
      arenaSlug: channels.arenaSlug,
      bridgeSyncMode: channels.bridgeSyncMode,
    })
    .from(channels)
    .where(
      and(
        eq(channels.ownerId, params.userId),
        isNotNull(channels.arenaChannelId)
      )
    );

  // Also inspect if any linkedChannel block holds an arenaSnapshotJson.owner
  for (const ch of candidateChannels) {
    const [linkedBlock] = await db
      .select({ arenaSnapshotJson: blocks.arenaSnapshotJson })
      .from(blocks)
      .where(eq(blocks.linkedChannelId, ch.id))
      .limit(1);

    const embeddedOwner = extractEmbeddedUser(linkedBlock?.arenaSnapshotJson, [
      "owner",
      "user",
    ]);
    if (!embeddedOwner) continue;
    if (isSameAsConnectedOwner(embeddedOwner, ownerContext)) continue;

    const remote = await upsertRemoteUserRecord(embeddedOwner);
    if (!remote || remote.userId === params.userId) continue;
    if (remote.created) remoteUsersCreated += 1;

    await db
      .update(channels)
      .set({
        ownerId: remote.userId,
        bridgeSyncMode: "pull_mirror",
      })
      .where(eq(channels.id, ch.id));
    channelsRepaired += 1;
  }

  return {
    channelsRepaired,
    blocksRepaired,
    remoteUsersCreated,
  };
}

/**
 * Top-level idempotent ownership repair wrapper across Demo Mode and PostgreSQL.
 */
export async function repairSyncedOwnership(options?: {
  userId?: string;
  myArenaUserId?: number | null;
  myArenaUsername?: string | null;
}): Promise<OwnershipRepairResult> {
  if (isDemoModeEnabled()) {
    return repairDemoSyncedOwnership();
  }

  if (!options?.userId) {
    return { channelsRepaired: 0, blocksRepaired: 0, remoteUsersCreated: 0 };
  }

  return repairSyncedOwnershipForUser({
    userId: options.userId,
    myArenaUserId: options.myArenaUserId,
    myArenaUsername: options.myArenaUsername,
  });
}
