import { eq } from "drizzle-orm";
import { db } from "@/db";
import { arenaCredentials } from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { getDemoArenaResolvedToken } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import type { ArenaTokenScope, ArenaUserTier } from "@/lib/types";

export interface ResolvedArenaToken {
  token: string | null;
  scope: ArenaTokenScope | null;
  source: "user" | "server" | "none";
  localUserId: string | null;
  arenaUserId: number | null;
  arenaUsername: string | null;
  arenaTier: ArenaUserTier | null;
}

/**
 * Resolves the Are.na Bearer token for server-side bridge calls and BullMQ workers
 * without importing Next.js runtime APIs.
 * Priority:
 * 1. In preview demo mode: the server-side AES-256-GCM encrypted demo PAT (or server env fallback).
 * 2. The authenticated user's encrypted `arena_credentials` row (decrypted strictly in memory).
 * 3. Server-level `process.env.ARENA_ACCESS_TOKEN` fallback.
 */
export async function resolveArenaTokenForUser(
  userId?: string | null
): Promise<ResolvedArenaToken> {
  if (isDemoModeEnabled()) {
    return getDemoArenaResolvedToken(userId ?? null);
  }

  if (userId) {
    try {
      const [cred] = await db
        .select()
        .from(arenaCredentials)
        .where(eq(arenaCredentials.userId, userId))
        .limit(1);

      if (cred?.accessTokenEnc) {
        const decrypted = decryptSecret(cred.accessTokenEnc);
        if (decrypted.trim()) {
          return {
            token: decrypted.trim(),
            scope: cred.scope,
            source: "user",
            localUserId: userId,
            arenaUserId: cred.arenaUserId ?? null,
            arenaUsername: cred.arenaUsername ?? null,
            arenaTier: cred.arenaTier ?? null,
          };
        }
      }
    } catch (err) {
      console.warn(
        "[loc.al] Failed to decrypt stored Are.na credential for user; falling back to server token:",
        err instanceof Error ? err.message : "unknown error"
      );
    }
  }

  const serverToken = process.env.ARENA_ACCESS_TOKEN?.trim() || "";
  if (serverToken) {
    return {
      token: serverToken,
      scope: "write",
      source: "server",
      localUserId: userId ?? null,
      arenaUserId: null,
      arenaUsername: null,
      arenaTier: null,
    };
  }

  return {
    token: null,
    scope: null,
    source: "none",
    localUserId: userId ?? null,
    arenaUserId: null,
    arenaUsername: null,
    arenaTier: null,
  };
}
