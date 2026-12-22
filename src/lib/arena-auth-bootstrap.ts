import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  arenaCredentials,
  userPreferences,
  users,
  type User,
} from "@/db/schema";
import {
  sanitizeExactArenaUsername,
  syncLocalUserWithArenaIdentity,
} from "@/lib/arena-identity";
import type { ArenaTokenVerificationResult } from "@/lib/arena-oauth";
import { syncArenaSocialGraph } from "@/lib/arena-social-sync";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { DEFAULT_USER_PREFERENCES } from "@/lib/auth-policy";
import {
  encryptSecret,
  generateOpaqueToken,
  hashPassword,
} from "@/lib/crypto";
import { upgradeOwnedPullMirrorChannelsToBidirectional } from "@/lib/sync-engine";
import type {
  ArenaAuthMethod,
  ArenaConnectionSummary,
  UserPreferencesSummary,
} from "@/lib/types";

export interface BootstrapOwnerFromArenaIdentityParams {
  authMethod: ArenaAuthMethod;
  accessToken: string;
  verified: ArenaTokenVerificationResult;
}

export interface BootstrapOwnerFromArenaIdentityResult {
  user: User;
  arenaConnection: ArenaConnectionSummary;
  preferences: UserPreferencesSummary;
}

/**
 * Finds or bootstraps the local owner account from a verified Are.na `/v3/me`
 * identity, mirrors exact username/name/avatar/bio, stores encrypted Are.na
 * credentials, upgrades owned pull-mirror channels to bidirectional when write
 * scope is granted, and triggers a non-blocking initial social graph sync.
 */
export async function bootstrapOwnerFromArenaIdentity(
  params: BootstrapOwnerFromArenaIdentityParams
): Promise<BootstrapOwnerFromArenaIdentityResult> {
  const { authMethod, accessToken, verified } = params;
  const now = new Date();

  // 1. Look up existing user by arenaUserId first, then fall back to isLocalOwner = true
  let [owner] = await db
    .select()
    .from(users)
    .where(eq(users.arenaUserId, verified.arenaUserId))
    .limit(1);

  if (!owner) {
    [owner] = await db
      .select()
      .from(users)
      .where(eq(users.isLocalOwner, true))
      .limit(1);
  }

  if (!owner) {
    const initialUsername =
      sanitizeExactArenaUsername(verified.arenaUsername) ??
      `arena-${verified.arenaUserId}`;
    const randomPasswordHash = await hashPassword(generateOpaqueToken(32));

    const [created] = await db
      .insert(users)
      .values({
        username: initialUsername,
        fullName: verified.arenaFullName,
        bio: verified.arenaBio,
        isLocalOwner: true,
        role: "admin",
        arenaUserId: verified.arenaUserId,
        passwordHash: randomPasswordHash,
        lastLoginAt: now,
      })
      .returning();

    owner = created;
  } else {
    const patch: {
      isLocalOwner?: boolean;
      role?: "admin";
      passwordHash?: string;
      lastLoginAt: Date;
    } = {
      lastLoginAt: now,
    };

    if (!owner.isLocalOwner) {
      patch.isLocalOwner = true;
    }
    if (owner.role !== "admin") {
      patch.role = "admin";
    }
    if (!owner.passwordHash) {
      patch.passwordHash = await hashPassword(generateOpaqueToken(32));
    }

    const [updatedOwner] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, owner.id))
      .returning();

    if (updatedOwner) {
      owner = updatedOwner;
    }
  }

  // 2. Mirror exact Are.na username, display name, locally cached avatar, and bio
  const mirrored = await syncLocalUserWithArenaIdentity({
    userId: owner.id,
    arenaUserId: verified.arenaUserId,
    arenaUsername: verified.arenaUsername,
    arenaFullName: verified.arenaFullName,
    arenaAvatarUrl: verified.arenaAvatarUrl,
    arenaBio: verified.arenaBio,
  });

  if (mirrored) {
    owner = {
      ...owner,
      username: mirrored.username,
      fullName: mirrored.fullName,
      avatarPath: mirrored.avatarPath,
      bio: mirrored.bio,
      arenaUserId: mirrored.arenaUserId,
    };
  }

  // 3. Upsert AES-256-GCM encrypted Are.na credentials
  const accessTokenEnc = encryptSecret(accessToken);

  const [savedCred] = await db
    .insert(arenaCredentials)
    .values({
      userId: owner.id,
      authMethod,
      accessTokenEnc,
      scope: verified.scope,
      arenaUserId: verified.arenaUserId,
      arenaUsername: verified.arenaUsername,
      arenaTier: verified.arenaTier,
      connectedAt: now,
      lastVerifiedAt: now,
    })
    .onConflictDoUpdate({
      target: arenaCredentials.userId,
      set: {
        authMethod,
        accessTokenEnc,
        scope: verified.scope,
        arenaUserId: verified.arenaUserId,
        arenaUsername: verified.arenaUsername,
        arenaTier: verified.arenaTier,
        connectedAt: now,
        lastVerifiedAt: now,
      },
    })
    .returning({
      authMethod: arenaCredentials.authMethod,
      scope: arenaCredentials.scope,
      arenaUserId: arenaCredentials.arenaUserId,
      arenaUsername: arenaCredentials.arenaUsername,
      arenaTier: arenaCredentials.arenaTier,
      connectedAt: arenaCredentials.connectedAt,
      lastVerifiedAt: arenaCredentials.lastVerifiedAt,
    });

  // 4. Upgrade owned pull-mirror channels to bidirectional sync when write scope is available
  if (verified.scope === "write") {
    await upgradeOwnedPullMirrorChannelsToBidirectional(owner.id);
  }

  // 5. Trigger non-blocking initial social graph sync so Following/Followers hydrate immediately
  void createArenaV3ClientForUser(owner.id, { mode: "interactive" })
    .then((client) =>
      client.isAuthenticated
        ? syncArenaSocialGraph({
            userId: owner.id,
            client,
            targetRef: verified.arenaUsername,
            targetArenaUsername: verified.arenaUsername,
          })
        : undefined
    )
    .catch(() => {});

  // Load user preferences (or defaults) for complete AuthMeResponse assembly
  const [prefRow] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, owner.id))
    .limit(1);

  const preferences: UserPreferencesSummary = prefRow
    ? {
        theme: prefRow.theme,
        defaultChannelView: prefRow.defaultChannelView,
        gridDensity: prefRow.gridDensity,
        showLandingSplash: prefRow.showLandingSplash,
        autoPruneEnabled: prefRow.autoPruneEnabled,
        onlineBlockCap: prefRow.onlineBlockCap,
        pruneHighWater: prefRow.pruneHighWater,
        pruneLowWater: prefRow.pruneLowWater,
        syncIntervalMinutes: prefRow.syncIntervalMinutes,
        pruneIntervalMinutes: prefRow.pruneIntervalMinutes,
        autoSyncNewChannels: prefRow.autoSyncNewChannels,
        discoveryHalfLifeDays: prefRow.discoveryHalfLifeDays,
        discoveryCacheMaxGb: prefRow.discoveryCacheMaxGb,
        minifluxEnabled: prefRow.minifluxEnabled,
      }
    : { ...DEFAULT_USER_PREFERENCES };

  const arenaConnection: ArenaConnectionSummary = {
    connected: true,
    authMethod: savedCred.authMethod,
    scope: savedCred.scope,
    arenaUserId: savedCred.arenaUserId ?? null,
    arenaUsername: savedCred.arenaUsername ?? null,
    arenaTier: savedCred.arenaTier ?? null,
    connectedAt: savedCred.connectedAt.toISOString(),
    lastVerifiedAt: savedCred.lastVerifiedAt.toISOString(),
  };

  return {
    user: owner,
    arenaConnection,
    preferences,
  };
}
