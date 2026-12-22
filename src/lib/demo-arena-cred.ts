import fsSync from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { verifyArenaTokenLive } from "@/lib/arena-oauth";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { getDemoBaseDir } from "@/lib/demo-mode";
import type {
  ArenaConnectionSummary,
  ArenaTokenScope,
  ArenaUserTier,
} from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("demo-arena-cred must never be imported in client code.");
}

interface StoredDemoArenaCredential {
  accessTokenEnc: string;
  authMethod: "pat";
  scope: ArenaTokenScope;
  arenaUserId: number;
  arenaUsername: string;
  arenaFullName: string | null;
  arenaAvatarUrl?: string | null;
  arenaBio?: string | null;
  arenaTier: ArenaUserTier;
  connectedAt: string;
  lastVerifiedAt: string;
}

export interface DemoResolvedArenaToken {
  token: string | null;
  scope: ArenaTokenScope | null;
  source: "user" | "server" | "none";
  localUserId: string | null;
  arenaUserId: number | null;
  arenaUsername: string | null;
  arenaTier: ArenaUserTier | null;
}

declare global {
  var __localDemoArenaCred: StoredDemoArenaCredential | null | undefined;
}

function getEncryptedCredFilePath(): string {
  return path.join(getDemoBaseDir(), "arena-cred.enc.json");
}

function hasPersistentEncryptionKey(): boolean {
  return Boolean(process.env.SESSION_ENCRYPTION_KEY?.trim());
}

function readStoredCredential(): StoredDemoArenaCredential | null {
  if (globalThis.__localDemoArenaCred !== undefined) {
    return globalThis.__localDemoArenaCred;
  }

  if (hasPersistentEncryptionKey()) {
    try {
      const raw = fsSync.readFileSync(getEncryptedCredFilePath(), "utf8");
      const parsed = JSON.parse(raw) as StoredDemoArenaCredential;
      if (parsed?.accessTokenEnc && parsed.arenaUsername) {
        // Verify decryptability with current key
        decryptSecret(parsed.accessTokenEnc);
        globalThis.__localDemoArenaCred = parsed;
        return parsed;
      }
    } catch {
      // Missing or undecryptable file -> treat as disconnected
    }
  }

  globalThis.__localDemoArenaCred = null;
  return null;
}

async function persistEncryptedCredential(
  cred: StoredDemoArenaCredential | null
): Promise<void> {
  globalThis.__localDemoArenaCred = cred;

  const filePath = getEncryptedCredFilePath();
  if (!cred) {
    await fs.unlink(filePath).catch(() => undefined);
    return;
  }

  // Only persist encrypted ciphertext to disk when a stable SESSION_ENCRYPTION_KEY is configured.
  // Never store plaintext tokens anywhere on disk.
  if (hasPersistentEncryptionKey()) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(cred, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}

export function getDemoArenaConnectionSummary(): ArenaConnectionSummary | null {
  const cred = readStoredCredential();
  if (!cred) {
    return null;
  }

  return {
    connected: true,
    authMethod: cred.authMethod,
    scope: cred.scope,
    arenaUserId: cred.arenaUserId,
    arenaUsername: cred.arenaUsername,
    arenaTier: cred.arenaTier,
    connectedAt: cred.connectedAt,
    lastVerifiedAt: cred.lastVerifiedAt,
  };
}

export interface DemoArenaAccessTokenRecord {
  token: string;
  scope: ArenaTokenScope;
  arenaUserId: number;
  arenaUsername: string;
  arenaTier: ArenaUserTier;
  connectedAt: string;
  lastVerifiedAt: string;
}

/**
 * Returns the decrypted Demo Mode Are.na Personal Access Token and metadata
 * if a user token is currently connected, or `null` when disconnected.
 */
export function getDemoArenaAccessToken(): DemoArenaAccessTokenRecord | null {
  const cred = readStoredCredential();
  if (!cred?.accessTokenEnc) return null;
  try {
    const token = decryptSecret(cred.accessTokenEnc).trim();
    if (!token) return null;
    return {
      token,
      scope: cred.scope,
      arenaUserId: cred.arenaUserId,
      arenaUsername: cred.arenaUsername,
      arenaTier: cred.arenaTier,
      connectedAt: cred.connectedAt,
      lastVerifiedAt: cred.lastVerifiedAt,
    };
  } catch {
    return null;
  }
}

export async function updateDemoArenaCredentialMetadata(patch: {
  arenaUserId?: number;
  arenaUsername?: string;
  arenaFullName?: string | null;
  arenaAvatarUrl?: string | null;
  arenaBio?: string | null;
  arenaTier?: ArenaUserTier;
  scope?: ArenaTokenScope;
  lastVerifiedAt?: string;
}): Promise<ArenaConnectionSummary | null> {
  const current = readStoredCredential();
  if (!current) return null;

  const updated: StoredDemoArenaCredential = {
    ...current,
    ...(patch.arenaUserId !== undefined ? { arenaUserId: patch.arenaUserId } : {}),
    ...(patch.arenaUsername !== undefined
      ? { arenaUsername: patch.arenaUsername }
      : {}),
    ...(patch.arenaFullName !== undefined
      ? { arenaFullName: patch.arenaFullName }
      : {}),
    ...(patch.arenaAvatarUrl !== undefined
      ? { arenaAvatarUrl: patch.arenaAvatarUrl }
      : {}),
    ...(patch.arenaBio !== undefined ? { arenaBio: patch.arenaBio } : {}),
    ...(patch.arenaTier !== undefined ? { arenaTier: patch.arenaTier } : {}),
    ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
    lastVerifiedAt: patch.lastVerifiedAt ?? new Date().toISOString(),
  };

  await persistEncryptedCredential(updated);

  return {
    connected: true,
    authMethod: updated.authMethod,
    scope: updated.scope,
    arenaUserId: updated.arenaUserId,
    arenaUsername: updated.arenaUsername,
    arenaTier: updated.arenaTier,
    connectedAt: updated.connectedAt,
    lastVerifiedAt: updated.lastVerifiedAt,
  };
}

export function getDemoArenaResolvedToken(
  userId?: string | null
): DemoResolvedArenaToken {
  const cred = readStoredCredential();
  if (cred?.accessTokenEnc) {
    try {
      const decrypted = decryptSecret(cred.accessTokenEnc).trim();
      if (decrypted) {
        return {
          token: decrypted,
          scope: cred.scope,
          source: "user",
          localUserId: userId ?? "00000000-0000-4000-8000-000000000001",
          arenaUserId: cred.arenaUserId,
          arenaUsername: cred.arenaUsername,
          arenaTier: cred.arenaTier,
        };
      }
    } catch {
      // Fall through to env fallback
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

/**
 * Verifies a Personal Access Token live against `GET https://api.are.na/v3/me`,
 * encrypts it with AES-256-GCM strictly server-side, and stores it for preview sync.
 */
export async function saveDemoArenaPat(
  rawToken: string,
  options?: {
    verifier?: (
      accessToken: string
    ) => Promise<
      Omit<
        Awaited<ReturnType<typeof verifyArenaTokenLive>>,
        "arenaAvatarUrl" | "arenaBio"
      > & {
        arenaAvatarUrl?: string | null;
        arenaBio?: string | null;
      }
    >;
  }
): Promise<{
  arenaConnection: ArenaConnectionSummary;
  arenaFullName: string | null;
  arenaAvatarUrl: string | null;
  arenaBio: string | null;
  warning: string | null;
}> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 10) {
    throw new Error("Paste a valid Are.na Personal Access Token.");
  }

  const verifier = options?.verifier ?? verifyArenaTokenLive;
  const verified = await verifier(trimmed);
  const nowIso = new Date().toISOString();

  const stored: StoredDemoArenaCredential = {
    accessTokenEnc: encryptSecret(trimmed),
    authMethod: "pat",
    scope: verified.scope,
    arenaUserId: verified.arenaUserId,
    arenaUsername: verified.arenaUsername,
    arenaFullName: verified.arenaFullName,
    arenaAvatarUrl: verified.arenaAvatarUrl ?? null,
    arenaBio: verified.arenaBio ?? null,
    arenaTier: verified.arenaTier,
    connectedAt: nowIso,
    lastVerifiedAt: nowIso,
  };

  await persistEncryptedCredential(stored);

  return {
    arenaConnection: {
      connected: true,
      authMethod: "pat",
      scope: stored.scope,
      arenaUserId: stored.arenaUserId,
      arenaUsername: stored.arenaUsername,
      arenaTier: stored.arenaTier,
      connectedAt: stored.connectedAt,
      lastVerifiedAt: stored.lastVerifiedAt,
    },
    arenaFullName: stored.arenaFullName,
    arenaAvatarUrl: stored.arenaAvatarUrl ?? null,
    arenaBio: stored.arenaBio ?? null,
    warning:
      stored.scope === "read"
        ? "Read-only token verified. Pull sync and live Are.na browsing are enabled; pushing edits back to Are.na requires a write-scoped token."
        : null,
  };
}

export async function clearDemoArenaPat(): Promise<void> {
  await persistEncryptedCredential(null);
}

export function resetDemoArenaCredForTests(): void {
  globalThis.__localDemoArenaCred = undefined;
}
