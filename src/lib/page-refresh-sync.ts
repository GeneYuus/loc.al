/**
 * Rate-limit-safe client-side Page-Refresh Auto-Sync coordinator.
 *
 * Keeps `loc.al` synchronized with Are.na whenever a signed-in user refreshes
 * the browser or opens a fresh page, while keeping SPA route transitions 0ms
 * and protecting Are.na rate limits via per-scope cooldowns and single-flight
 * coalescing.
 */

import {
  emitVaultMutation,
  type VaultMutationInput,
} from "@/lib/vault-events";
import type { ChannelDetail, SyncRunSummary } from "@/lib/types";

export const GLOBAL_REFRESH_SYNC_COOLDOWN_MS = 30_000;
export const PROFILE_REFRESH_SYNC_COOLDOWN_MS = 30_000;
export const CHANNEL_REFRESH_SYNC_COOLDOWN_MS = 20_000;
export const GROUP_REFRESH_SYNC_COOLDOWN_MS = 30_000;
export const REFRESH_SYNC_STORAGE_PREFIX = "loc_al_rsync_v1:";

const DEFAULT_STATUS_POLL_DELAYS_MS = [1_500, 2_000, 2_500, 3_000, 3_000, 3_000, 3_000, 3_000] as const;

export type PageNavigationType =
  | "reload"
  | "navigate"
  | "back_forward"
  | "prerender"
  | "unknown";

const memoryCooldowns = new Map<string, number>();
const inflightScopes = new Map<string, Promise<unknown>>();
let initialDocumentPathSnapshot: string | null | undefined;
const consumedInitialRouteScopes = new Set<string>();

function normalizePathname(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  const withoutTrailing = trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
  return withoutTrailing.toLowerCase();
}

function getSessionStorageSafe(
  override?: Storage | null
): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (
      typeof globalThis !== "undefined" &&
      "sessionStorage" in globalThis &&
      globalThis.sessionStorage
    ) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore SecurityError / disabled storage
  }
  return null;
}

/**
 * Reads the browser navigation entry type for the current document lifecycle.
 */
export function detectPageNavigationType(
  perf?: Pick<Performance, "getEntriesByType"> | null
): PageNavigationType {
  try {
    const resolvedPerf =
      perf ?? (typeof performance !== "undefined" ? performance : null);
    if (!resolvedPerf || typeof resolvedPerf.getEntriesByType !== "function") {
      return "unknown";
    }
    const entries = resolvedPerf.getEntriesByType("navigation");
    const first = entries[0] as { type?: string } | undefined;
    const navType = first?.type;
    if (
      navType === "reload" ||
      navType === "navigate" ||
      navType === "back_forward" ||
      navType === "prerender"
    ) {
      return navType;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Returns `true` when the current browser document was loaded via an explicit
 * page refresh (F5, Cmd+R, reload button, or pull-to-refresh).
 */
export function isBrowserPageReload(
  perf?: Pick<Performance, "getEntriesByType"> | null
): boolean {
  return detectPageNavigationType(perf) === "reload";
}

/**
 * Captures the initial pathname of the current browser document once so
 * workspaces can distinguish a full page load/reload from an in-app SPA route
 * transition.
 */
export function getInitialDocumentPathname(fallbackPath?: string | null): string | null {
  if (initialDocumentPathSnapshot !== undefined) {
    return initialDocumentPathSnapshot;
  }
  if (typeof window !== "undefined" && window.location?.pathname) {
    initialDocumentPathSnapshot = normalizePathname(window.location.pathname);
    return initialDocumentPathSnapshot;
  }
  if (fallbackPath) {
    initialDocumentPathSnapshot = normalizePathname(fallbackPath);
    return initialDocumentPathSnapshot;
  }
  return null;
}

/**
 * Consumes a one-shot refresh allowance for the initial document pathname.
 * Returns `true` ONLY when `currentPathname` matches the document's initial
 * loaded/reloaded path and has not already been consumed for `scopeKey`, so
 * subsequent SPA route navigations stay 0ms with zero extra sync traffic.
 */
export function consumeInitialDocumentRefresh(
  scopeKey: string,
  currentPathname: string | null | undefined,
  options?: { initialPathname?: string | null }
): boolean {
  const initialPath =
    options?.initialPathname !== undefined
      ? options.initialPathname
        ? normalizePathname(options.initialPathname)
        : null
      : getInitialDocumentPathname();
  if (!initialPath || !currentPathname) return false;
  if (normalizePathname(currentPathname) !== initialPath) {
    return false;
  }
  if (consumedInitialRouteScopes.has(scopeKey)) {
    return false;
  }
  consumedInitialRouteScopes.add(scopeKey);
  return true;
}

export function shouldRunPageRefreshSync(options: {
  authenticated: boolean;
  arenaConnected: boolean;
}): boolean {
  return Boolean(options.authenticated && options.arenaConnected);
}

function readLastTriggeredAt(
  scopeKey: string,
  storage: Storage | null
): number | null {
  const memVal = memoryCooldowns.get(scopeKey);
  let storedVal: number | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(`${REFRESH_SYNC_STORAGE_PREFIX}${scopeKey}`);
      if (raw) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          storedVal = parsed;
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }
  if (typeof memVal === "number" && typeof storedVal === "number") {
    return Math.max(memVal, storedVal);
  }
  if (typeof memVal === "number") return memVal;
  return storedVal;
}

export function canTriggerScopedRefreshSync(
  scopeKey: string,
  cooldownMs: number,
  options?: { now?: number; storage?: Storage | null }
): boolean {
  const now = options?.now ?? Date.now();
  const storage = getSessionStorageSafe(options?.storage);
  const lastAt = readLastTriggeredAt(scopeKey, storage);
  if (lastAt === null) return true;
  return now - lastAt >= cooldownMs;
}

export function markScopedRefreshSyncTriggered(
  scopeKey: string,
  options?: { now?: number; storage?: Storage | null }
): void {
  const now = options?.now ?? Date.now();
  memoryCooldowns.set(scopeKey, now);
  const storage = getSessionStorageSafe(options?.storage);
  if (storage) {
    try {
      storage.setItem(`${REFRESH_SYNC_STORAGE_PREFIX}${scopeKey}`, String(now));
    } catch {
      // Ignore QuotaExceededError / disabled storage
    }
  }
}

export function resetPageRefreshSyncStateForTests(options?: {
  initialPathname?: string | null;
  storage?: Storage | null;
}): void {
  memoryCooldowns.clear();
  inflightScopes.clear();
  consumedInitialRouteScopes.clear();
  initialDocumentPathSnapshot =
    options && "initialPathname" in options
      ? options.initialPathname
        ? normalizePathname(options.initialPathname)
        : null
      : undefined;
  const storage = getSessionStorageSafe(options?.storage);
  if (storage) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(REFRESH_SYNC_STORAGE_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
  }
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GlobalPageRefreshSyncResult {
  triggered: boolean;
  reason:
    | "completed"
    | "queued"
    | "skipped_unauthenticated"
    | "skipped_cooldown"
    | "skipped_error";
  emittedUpdate: boolean;
  coalesced?: boolean;
  runId?: string | null;
}

/**
 * Triggers an incremental Are.na pull on full page load/reload (respecting a
 * 30s cooldown and single-flight coalescing), tracks completion, and broadcasts
 * a `sync-completed` vault mutation so any mounted workspace updates in place.
 *
 * Completely silent on offline/network/rate-limit failures so automatic page
 * refreshes never disrupt reading with error banners.
 */
export async function runGlobalPageRefreshSync(options: {
  authenticated: boolean;
  arenaConnected: boolean;
  force?: boolean;
  cooldownMs?: number;
  fetchFn?: typeof fetch;
  storage?: Storage | null;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  pollDelaysMs?: readonly number[];
  emitMutation?: (input: VaultMutationInput) => void;
  signal?: AbortSignal;
}): Promise<GlobalPageRefreshSyncResult> {
  if (!shouldRunPageRefreshSync(options)) {
    return {
      triggered: false,
      reason: "skipped_unauthenticated",
      emittedUpdate: false,
    };
  }

  const scopeKey = "global:vault";
  const existing = inflightScopes.get(scopeKey);
  if (existing) {
    return existing as Promise<GlobalPageRefreshSyncResult>;
  }

  const nowFn = options.now ?? Date.now;
  const cooldownMs = options.cooldownMs ?? GLOBAL_REFRESH_SYNC_COOLDOWN_MS;
  const storage = getSessionStorageSafe(options.storage);

  if (
    !options.force &&
    !canTriggerScopedRefreshSync(scopeKey, cooldownMs, {
      now: nowFn(),
      storage,
    })
  ) {
    return {
      triggered: false,
      reason: "skipped_cooldown",
      emittedUpdate: false,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const pollDelays = options.pollDelaysMs ?? DEFAULT_STATUS_POLL_DELAYS_MS;
  const emit = options.emitMutation ?? ((input) => emitVaultMutation(input));

  markScopedRefreshSyncTriggered(scopeKey, { now: nowFn(), storage });

  const task = (async (): Promise<GlobalPageRefreshSyncResult> => {
    try {
      const triggerRes = await fetchFn("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: options.signal,
        body: JSON.stringify({
          direction: "pull",
          forceFull: false,
          bypassCache: true,
        }),
      });

      if (!triggerRes.ok) {
        return {
          triggered: false,
          reason: "skipped_error",
          emittedUpdate: false,
        };
      }

      const payload = (await triggerRes.json().catch(() => null)) as {
        skipped?: boolean;
        coalesced?: boolean;
        run?: SyncRunSummary | null;
      } | null;

      if (!payload || payload.skipped) {
        return {
          triggered: false,
          reason: "skipped_error",
          emittedUpdate: false,
        };
      }

      const run = payload.run ?? null;
      // Demo Mode (or synchronous completion): emit immediately if completed
      if (run?.status === "completed") {
        const hasChanges =
          (run.channelsSynced ?? 0) > 0 || (run.blocksPulled ?? 0) > 0;
        if (hasChanges || !payload.coalesced) {
          emit({ kind: "sync-completed" });
          return {
            triggered: true,
            reason: "completed",
            emittedUpdate: true,
            coalesced: Boolean(payload.coalesced),
            runId: run.id,
          };
        }
        return {
          triggered: true,
          reason: "completed",
          emittedUpdate: false,
          coalesced: Boolean(payload.coalesced),
          runId: run.id,
        };
      }

      // Production BullMQ worker: poll sync status with bounded backoff until
      // the active run finishes, then broadcast vault update cleanly in place.
      const targetRunId = run?.id ?? null;
      for (const delayMs of pollDelays) {
        if (options.signal?.aborted) {
          return {
            triggered: true,
            reason: "queued",
            emittedUpdate: false,
            coalesced: Boolean(payload.coalesced),
            runId: targetRunId,
          };
        }
        await sleepFn(delayMs);
        if (options.signal?.aborted) {
          return {
            triggered: true,
            reason: "queued",
            emittedUpdate: false,
            coalesced: Boolean(payload.coalesced),
            runId: targetRunId,
          };
        }

        const statusRes = await fetchFn("/api/sync/status", {
          cache: "no-store",
          signal: options.signal,
        }).catch(() => null);
        if (!statusRes?.ok) {
          continue;
        }
        const statusJson = (await statusRes.json().catch(() => null)) as {
          runs?: SyncRunSummary[];
        } | null;
        const runs = statusJson?.runs ?? [];
        const matched = targetRunId
          ? runs.find((r) => r.id === targetRunId)
          : runs[0];

        if (!matched) continue;
        if (matched.status === "completed") {
          emit({ kind: "sync-completed" });
          return {
            triggered: true,
            reason: "completed",
            emittedUpdate: true,
            coalesced: Boolean(payload.coalesced),
            runId: matched.id,
          };
        }
        if (matched.status === "failed") {
          return {
            triggered: true,
            reason: "skipped_error",
            emittedUpdate: false,
            coalesced: Boolean(payload.coalesced),
            runId: matched.id,
          };
        }
      }

      return {
        triggered: true,
        reason: "queued",
        emittedUpdate: false,
        coalesced: Boolean(payload.coalesced),
        runId: targetRunId,
      };
    } catch {
      return {
        triggered: false,
        reason: "skipped_error",
        emittedUpdate: false,
      };
    }
  })();

  inflightScopes.set(scopeKey, task);
  void task.finally(() => {
    if (inflightScopes.get(scopeKey) === task) {
      inflightScopes.delete(scopeKey);
    }
  });
  return task;
}

export interface ProfilePageRefreshSyncResult {
  triggered: boolean;
  reconciledCollaborators: number;
  newlyDiscoveredChannels: number;
  emittedUpdate: boolean;
}

/**
 * Reconciles the signed-in owner's Are.na identity, social counts, and
 * collaborative channels immediately on profile page refresh, emitting a vault
 * mutation as soon as updates are persisted so the grid refreshes in place
 * without requiring a second page reload.
 */
export async function runOwnerProfilePageRefreshSync(options: {
  username: string;
  authenticated: boolean;
  arenaConnected: boolean;
  force?: boolean;
  cooldownMs?: number;
  fetchFn?: typeof fetch;
  storage?: Storage | null;
  now?: () => number;
  emitMutation?: (input: VaultMutationInput) => void;
  signal?: AbortSignal;
}): Promise<ProfilePageRefreshSyncResult> {
  if (!shouldRunPageRefreshSync(options) || !options.username.trim()) {
    return {
      triggered: false,
      reconciledCollaborators: 0,
      newlyDiscoveredChannels: 0,
      emittedUpdate: false,
    };
  }

  const scopeKey = `profile:${options.username.trim().toLowerCase()}`;
  const existing = inflightScopes.get(scopeKey);
  if (existing) {
    return existing as Promise<ProfilePageRefreshSyncResult>;
  }

  const nowFn = options.now ?? Date.now;
  const cooldownMs = options.cooldownMs ?? PROFILE_REFRESH_SYNC_COOLDOWN_MS;
  const storage = getSessionStorageSafe(options.storage);

  if (
    !options.force &&
    !canTriggerScopedRefreshSync(scopeKey, cooldownMs, {
      now: nowFn(),
      storage,
    })
  ) {
    return {
      triggered: false,
      reconciledCollaborators: 0,
      newlyDiscoveredChannels: 0,
      emittedUpdate: false,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const emit = options.emitMutation ?? ((input) => emitVaultMutation(input));

  markScopedRefreshSyncTriggered(scopeKey, { now: nowFn(), storage });

  const task = (async (): Promise<ProfilePageRefreshSyncResult> => {
    try {
      const res = await fetchFn("/api/auth/arena/refresh-profile", {
        method: "POST",
        cache: "no-store",
        signal: options.signal,
      });
      if (!res.ok) {
        return {
          triggered: false,
          reconciledCollaborators: 0,
          newlyDiscoveredChannels: 0,
          emittedUpdate: false,
        };
      }
      const payload = (await res.json().catch(() => null)) as {
        reconciledCollaborators?: number;
        newlyDiscoveredChannels?: number;
      } | null;

      const reconciledCollaborators =
        typeof payload?.reconciledCollaborators === "number"
          ? payload.reconciledCollaborators
          : 0;
      const newlyDiscoveredChannels =
        typeof payload?.newlyDiscoveredChannels === "number"
          ? payload.newlyDiscoveredChannels
          : 0;

      emit({ kind: "sync-completed" });
      return {
        triggered: true,
        reconciledCollaborators,
        newlyDiscoveredChannels,
        emittedUpdate: true,
      };
    } catch {
      return {
        triggered: false,
        reconciledCollaborators: 0,
        newlyDiscoveredChannels: 0,
        emittedUpdate: false,
      };
    }
  })();

  inflightScopes.set(scopeKey, task);
  void task.finally(() => {
    if (inflightScopes.get(scopeKey) === task) {
      inflightScopes.delete(scopeKey);
    }
  });
  return task;
}

export interface ChannelRefreshPayloadLike {
  channel?: ChannelDetail;
  totalConnections?: number;
  page?: number;
  per?: number;
  refreshSummary?: {
    syncedBlocks: number;
    updatedPositions: number;
    partialSync: boolean;
    lastSyncedAt: string;
    message: string;
  };
}

export interface ChannelPageRefreshSyncResult {
  triggered: boolean;
  payload: ChannelRefreshPayloadLike | null;
}

/**
 * Runs a silent, cache-bypassing single-board live pull when a user refreshes
 * a locally mirrored Are.na channel page (subject to a 20s per-channel cooldown).
 */
export async function runChannelPageRefreshSync(options: {
  slug: string;
  ownerHint?: string | null;
  sort?: string;
  dir?: string;
  per?: number;
  authenticated: boolean;
  arenaConnected: boolean;
  isArenaLinked: boolean;
  force?: boolean;
  cooldownMs?: number;
  fetchFn?: typeof fetch;
  storage?: Storage | null;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<ChannelPageRefreshSyncResult> {
  if (
    !shouldRunPageRefreshSync(options) ||
    !options.isArenaLinked ||
    !options.slug.trim()
  ) {
    return { triggered: false, payload: null };
  }

  const normalizedSlug = options.slug.trim().toLowerCase();
  const scopeKey = `channel:${normalizedSlug}`;
  const existing = inflightScopes.get(scopeKey);
  if (existing) {
    return existing as Promise<ChannelPageRefreshSyncResult>;
  }

  const nowFn = options.now ?? Date.now;
  const cooldownMs = options.cooldownMs ?? CHANNEL_REFRESH_SYNC_COOLDOWN_MS;
  const storage = getSessionStorageSafe(options.storage);

  if (
    !options.force &&
    !canTriggerScopedRefreshSync(scopeKey, cooldownMs, {
      now: nowFn(),
      storage,
    })
  ) {
    return { triggered: false, payload: null };
  }

  const fetchFn = options.fetchFn ?? fetch;
  markScopedRefreshSyncTriggered(scopeKey, { now: nowFn(), storage });

  const task = (async (): Promise<ChannelPageRefreshSyncResult> => {
    try {
      const res = await fetchFn(
        `/api/channels/${encodeURIComponent(options.slug.trim())}/refresh`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal: options.signal,
          body: JSON.stringify({
            sort: options.sort ?? "manual",
            dir: options.dir ?? "asc",
            per: options.per ?? 48,
            ownerHint: options.ownerHint || undefined,
          }),
        }
      );

      if (!res.ok) {
        return { triggered: true, payload: null };
      }

      const payload = (await res
        .json()
        .catch(() => null)) as ChannelRefreshPayloadLike | null;
      if (!payload?.channel) {
        return { triggered: true, payload: null };
      }
      return { triggered: true, payload };
    } catch {
      return { triggered: false, payload: null };
    }
  })();

  inflightScopes.set(scopeKey, task);
  void task.finally(() => {
    if (inflightScopes.get(scopeKey) === task) {
      inflightScopes.delete(scopeKey);
    }
  });
  return task;
}

export interface GroupPageRefreshSyncResult {
  triggered: boolean;
  emittedUpdate: boolean;
}

/**
 * Triggers a silent mirror refresh when the user reloads a locally mirrored
 * Are.na Group page, respecting a 30s per-group cooldown.
 */
export async function runMirroredGroupPageRefreshSync(options: {
  slug: string;
  isMirrored: boolean;
  authenticated: boolean;
  arenaConnected: boolean;
  force?: boolean;
  cooldownMs?: number;
  fetchFn?: typeof fetch;
  storage?: Storage | null;
  now?: () => number;
  emitMutation?: (input: VaultMutationInput) => void;
  signal?: AbortSignal;
}): Promise<GroupPageRefreshSyncResult> {
  if (
    !shouldRunPageRefreshSync(options) ||
    !options.isMirrored ||
    !options.slug.trim()
  ) {
    return { triggered: false, emittedUpdate: false };
  }

  const scopeKey = `group:${options.slug.trim().toLowerCase()}`;
  const existing = inflightScopes.get(scopeKey);
  if (existing) {
    return existing as Promise<GroupPageRefreshSyncResult>;
  }

  const nowFn = options.now ?? Date.now;
  const cooldownMs = options.cooldownMs ?? GROUP_REFRESH_SYNC_COOLDOWN_MS;
  const storage = getSessionStorageSafe(options.storage);

  if (
    !options.force &&
    !canTriggerScopedRefreshSync(scopeKey, cooldownMs, {
      now: nowFn(),
      storage,
    })
  ) {
    return { triggered: false, emittedUpdate: false };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const emit = options.emitMutation ?? ((input) => emitVaultMutation(input));
  markScopedRefreshSyncTriggered(scopeKey, { now: nowFn(), storage });

  const task = (async (): Promise<GroupPageRefreshSyncResult> => {
    try {
      const res = await fetchFn("/api/bridge/mirror-group", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: options.signal,
        body: JSON.stringify({
          groupSlug: options.slug.trim(),
          autoSync: true,
        }),
      });
      if (!res.ok) {
        return { triggered: false, emittedUpdate: false };
      }
      emit({ kind: "mirror-updated" });
      return { triggered: true, emittedUpdate: true };
    } catch {
      return { triggered: false, emittedUpdate: false };
    }
  })();

  inflightScopes.set(scopeKey, task);
  void task.finally(() => {
    if (inflightScopes.get(scopeKey) === task) {
      inflightScopes.delete(scopeKey);
    }
  });
  return task;
}
