import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { arenaCredentials, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { syncLocalUserWithArenaIdentity } from "@/lib/arena-identity";
import { verifyArenaTokenLive } from "@/lib/arena-oauth";
import {
  listLocalArenaSocialGraph,
  syncArenaSocialGraph,
} from "@/lib/arena-social-sync";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import {
  getOptionalSession,
  isAllowedCookieOrigin,
  serializeUserSummary,
} from "@/lib/auth";
import { decryptSecret } from "@/lib/crypto";
import {
  getDemoArenaAccessToken,
  updateDemoArenaCredentialMetadata,
} from "@/lib/demo-arena-cred";
import { reconcileDemoOwnerCollaborativeChannels } from "@/lib/demo-arena-sync";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  getDemoAuthMe,
  syncDemoUserWithArenaIdentity,
} from "@/lib/demo-store";
import { enqueueSyncChannel } from "@/lib/queue";
import { reconcileOwnerCollaborativeChannelsFromArena } from "@/lib/sync-engine";
import type { ArenaConnectionSummary } from "@/lib/types";

export const runtime = "nodejs";

const REFRESH_SOCIAL_MAX_PAGES = 4;

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin profile refresh blocked." },
        { status: 403 }
      );
    }

    if (isDemoModeEnabled()) {
      const demoCred = getDemoArenaAccessToken();
      if (!demoCred) {
        return NextResponse.json(
          { error: "No Are.na account connected." },
          { status: 400 }
        );
      }

      let verified;
      try {
        verified = await verifyArenaTokenLive(demoCred.token, demoCred.scope);
      } catch (verifyErr) {
        return NextResponse.json(
          {
            error:
              verifyErr instanceof Error
                ? verifyErr.message
                : "Could not refresh profile from Are.na.",
          },
          { status: 400 }
        );
      }

      await syncDemoUserWithArenaIdentity({
        arenaUsername: verified.arenaUsername,
        arenaFullName: verified.arenaFullName,
        arenaAvatarUrl: verified.arenaAvatarUrl,
        arenaBio: verified.arenaBio,
      });

      const refreshedAt = new Date().toISOString();
      const arenaConnection = await updateDemoArenaCredentialMetadata({
        arenaUserId: verified.arenaUserId,
        arenaUsername: verified.arenaUsername,
        arenaFullName: verified.arenaFullName,
        arenaAvatarUrl: verified.arenaAvatarUrl,
        arenaBio: verified.arenaBio,
        arenaTier: verified.arenaTier,
        scope: verified.scope,
        lastVerifiedAt: refreshedAt,
      });

      let socialCounts = { following: 0, followers: 0 };
      let reconciledCollaborators = 0;
      let newlyDiscoveredChannels = 0;
      try {
        const client = await createArenaV3ClientForUser(null, {
          mode: "interactive",
        });
        if (client.isAuthenticated) {
          const [synced, demoCollab] = await Promise.all([
            syncArenaSocialGraph({
              userId: null,
              client,
              targetRef: verified.arenaUsername,
              targetArenaUsername: verified.arenaUsername,
              maxPagesPerRelation: REFRESH_SOCIAL_MAX_PAGES,
            }),
            reconcileDemoOwnerCollaborativeChannels({
              arenaUsername: verified.arenaUsername,
              myArenaUserId: verified.arenaUserId,
              client,
            }).catch(() => null),
          ]);
          socialCounts = {
            following: synced.followingCount,
            followers: synced.followersCount,
          };
          reconciledCollaborators = demoCollab?.reconciledCollaborators ?? 0;
          newlyDiscoveredChannels = demoCollab?.newlyDiscoveredChannels ?? 0;
        }
      } catch {
        const existing = await listLocalArenaSocialGraph({
          userId: null,
          relation: "following",
          page: 1,
          per: 1,
        }).catch(() => null);
        if (existing) {
          socialCounts = existing.counts;
        }
      }

      const demoAuth = await getDemoAuthMe();

      return NextResponse.json({
        user: demoAuth.user,
        arenaConnection: arenaConnection ?? demoAuth.arenaConnection,
        socialCounts,
        reconciledCollaborators,
        newlyDiscoveredChannels,
        refreshedAt,
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        {
          error: "Sign in to refresh your Are.na profile.",
          requiresAuth: true,
        },
        { status: 401 }
      );
    }

    const [cred] = await db
      .select({
        userId: arenaCredentials.userId,
        authMethod: arenaCredentials.authMethod,
        accessTokenEnc: arenaCredentials.accessTokenEnc,
        scope: arenaCredentials.scope,
        arenaUserId: arenaCredentials.arenaUserId,
        arenaUsername: arenaCredentials.arenaUsername,
        arenaTier: arenaCredentials.arenaTier,
        connectedAt: arenaCredentials.connectedAt,
      })
      .from(arenaCredentials)
      .where(eq(arenaCredentials.userId, session.user.id))
      .limit(1);

    if (!cred?.accessTokenEnc) {
      return NextResponse.json(
        { error: "No Are.na account connected." },
        { status: 400 }
      );
    }

    let token: string;
    try {
      token = decryptSecret(cred.accessTokenEnc).trim();
    } catch {
      return NextResponse.json(
        { error: "Stored Are.na token could not be decrypted. Reconnect your token." },
        { status: 400 }
      );
    }

    if (!token) {
      return NextResponse.json(
        { error: "No Are.na account connected." },
        { status: 400 }
      );
    }

    let verified;
    try {
      verified = await verifyArenaTokenLive(token, cred.scope);
    } catch (verifyErr) {
      return NextResponse.json(
        {
          error:
            verifyErr instanceof Error
              ? verifyErr.message
              : "Could not refresh profile from Are.na.",
        },
        { status: 400 }
      );
    }

    await syncLocalUserWithArenaIdentity({
      userId: session.user.id,
      arenaUserId: verified.arenaUserId,
      arenaUsername: verified.arenaUsername,
      arenaFullName: verified.arenaFullName,
      arenaAvatarUrl: verified.arenaAvatarUrl,
      arenaBio: verified.arenaBio,
    });

    const now = new Date();
    const [updatedCred] = await db
      .update(arenaCredentials)
      .set({
        arenaUserId: verified.arenaUserId,
        arenaUsername: verified.arenaUsername,
        arenaTier: verified.arenaTier,
        scope: verified.scope,
        lastVerifiedAt: now,
      })
      .where(eq(arenaCredentials.userId, session.user.id))
      .returning({
        authMethod: arenaCredentials.authMethod,
        scope: arenaCredentials.scope,
        arenaUserId: arenaCredentials.arenaUserId,
        arenaUsername: arenaCredentials.arenaUsername,
        arenaTier: arenaCredentials.arenaTier,
        connectedAt: arenaCredentials.connectedAt,
        lastVerifiedAt: arenaCredentials.lastVerifiedAt,
      });

    let socialCounts = { following: 0, followers: 0 };
    let reconciledCollaborators = 0;
    let newlyDiscoveredChannels = 0;
    try {
      const client = await createArenaV3ClientForUser(session.user.id, {
        mode: "interactive",
      });
      if (client.isAuthenticated) {
        const [synced, collabRes] = await Promise.all([
          syncArenaSocialGraph({
            userId: session.user.id,
            client,
            targetRef: verified.arenaUsername,
            targetArenaUsername: verified.arenaUsername,
            maxPagesPerRelation: REFRESH_SOCIAL_MAX_PAGES,
          }),
          reconcileOwnerCollaborativeChannelsFromArena({
            userId: session.user.id,
            arenaUsername: verified.arenaUsername,
            myArenaUserId: verified.arenaUserId,
            client,
          }).catch(() => null),
        ]);
        socialCounts = {
          following: synced.followingCount,
          followers: synced.followersCount,
        };
        if (collabRes) {
          reconciledCollaborators = collabRes.reconciledCollaborators;
          newlyDiscoveredChannels = collabRes.newlyRegisteredChannels.length;
          // Enqueue block pulls for any newly discovered / unhydrated collaborative channels
          for (const target of collabRes.newlyRegisteredChannels.slice(0, 12)) {
            void enqueueSyncChannel({
              channelInput: target.arenaSlug || String(target.arenaChannelId),
              targetLocalChannelId: target.id,
              syncMode: "pull_mirror",
              actorUserId: session.user.id,
              bypassCache: true,
            }).catch(() => undefined);
          }
        }
      }
    } catch {
      const existing = await listLocalArenaSocialGraph({
        userId: session.user.id,
        relation: "following",
        page: 1,
        per: 1,
      }).catch(() => null);
      if (existing) {
        socialCounts = existing.counts;
      }
    }

    const [freshUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, session.user.id))
      .limit(1);

    const userSummary = serializeUserSummary(freshUser ?? session.user);

    const arenaConnection: ArenaConnectionSummary = {
      connected: true,
      authMethod: updatedCred?.authMethod ?? cred.authMethod,
      scope: updatedCred?.scope ?? verified.scope,
      arenaUserId: updatedCred?.arenaUserId ?? verified.arenaUserId,
      arenaUsername: updatedCred?.arenaUsername ?? verified.arenaUsername,
      arenaTier: updatedCred?.arenaTier ?? verified.arenaTier,
      connectedAt: (updatedCred?.connectedAt ?? cred.connectedAt).toISOString(),
      lastVerifiedAt: (updatedCred?.lastVerifiedAt ?? now).toISOString(),
    };

    return NextResponse.json({
      user: userSummary,
      arenaConnection,
      socialCounts,
      reconciledCollaborators,
      newlyDiscoveredChannels,
      refreshedAt: now.toISOString(),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
