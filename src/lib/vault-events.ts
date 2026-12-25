/**
 * Unified client-side Vault Mutation Event Bus for instant cross-modal and
 * cross-workspace indexing & cache invalidation (same-tab + cross-tab).
 */

import {
  clearBlockCache,
  clearCachedBlockDetails,
  invalidateCachedBlockDetail,
} from "@/lib/block-cache";
import {
  channelRouteKey,
  invalidateRouteCache,
} from "@/lib/route-cache";

export type VaultMutationKind =
  | "channel-created"
  | "channel-updated"
  | "channel-deleted"
  | "mirror-removed"
  | "mirror-updated"
  | "block-created"
  | "block-updated"
  | "block-deleted"
  | "connection-changed"
  | "sync-completed";

export interface VaultMutationInput {
  kind: VaultMutationKind;
  channelId?: string | null;
  channelSlug?: string | null;
  blockId?: string | null;
  blockIds?: string[];
}

export interface VaultMutationEvent extends VaultMutationInput {
  timestamp: number;
  sourceTabId: string;
}

export const VAULT_MUTATION_EVENT_NAME = "loc-al:vault-mutated";
export const VAULT_BROADCAST_CHANNEL_NAME = "loc-al-vault-sync";

const ROUTE_CACHE_PREFIXES: readonly string[] = [
  "/api/channels",
  "/api/feed",
  "/api/blocks",
  "/api/users",
  "/api/search",
  "/api/sync",
  "/api/arena/following",
  "/api/arena/groups",
];

const TAB_ID = `tab-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;

type VaultMutationListener = (event: VaultMutationEvent) => void;

const subscribers = new Set<VaultMutationListener>();
let sharedBroadcastChannel: BroadcastChannel | null = null;
let windowListenerAttached = false;

function notifySubscribers(event: VaultMutationEvent): void {
  for (const listener of Array.from(subscribers)) {
    try {
      listener(event);
    } catch {
      // Isolate individual listener errors so sibling workspaces still update
    }
  }
}

function handleWindowVaultEvent(raw: Event): void {
  const custom = raw as CustomEvent<VaultMutationEvent>;
  if (custom.detail && typeof custom.detail.kind === "string") {
    notifySubscribers(custom.detail);
  }
}

function handleBroadcastMessage(msg: MessageEvent<VaultMutationEvent>): void {
  const payload = msg.data;
  if (!payload || typeof payload.kind !== "string") return;
  if (payload.sourceTabId === TAB_ID) return;
  applyVaultMutationCacheInvalidation(payload);
  notifySubscribers(payload);
}

function attachSharedTransport(): void {
  if (typeof window === "undefined") return;

  if (!windowListenerAttached) {
    window.addEventListener(VAULT_MUTATION_EVENT_NAME, handleWindowVaultEvent);
    windowListenerAttached = true;
  }

  if (!sharedBroadcastChannel && typeof BroadcastChannel !== "undefined") {
    try {
      const bc = new BroadcastChannel(VAULT_BROADCAST_CHANNEL_NAME);
      bc.addEventListener("message", handleBroadcastMessage);
      sharedBroadcastChannel = bc;
    } catch {
      sharedBroadcastChannel = null;
    }
  }
}

function detachSharedTransportIfIdle(): void {
  if (subscribers.size > 0) return;

  if (typeof window !== "undefined" && windowListenerAttached) {
    window.removeEventListener(
      VAULT_MUTATION_EVENT_NAME,
      handleWindowVaultEvent
    );
    windowListenerAttached = false;
  }

  if (sharedBroadcastChannel) {
    const bc = sharedBroadcastChannel;
    sharedBroadcastChannel = null;
    bc.removeEventListener("message", handleBroadcastMessage);
    try {
      bc.close();
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Applies immediate synchronous in-memory cache invalidation across both
 * `route-cache.ts` and `block-cache.ts` so no modal or workspace reads stale
 * pre-mutation payloads.
 */
export function applyVaultMutationCacheInvalidation(
  input: VaultMutationInput
): void {
  for (const prefix of ROUTE_CACHE_PREFIXES) {
    invalidateRouteCache(prefix);
  }
  if (input.channelSlug) {
    invalidateRouteCache(channelRouteKey(input.channelSlug));
  }

  const affectedBlockIds = new Set<string>();
  if (input.blockId) affectedBlockIds.add(input.blockId);
  if (Array.isArray(input.blockIds)) {
    for (const id of input.blockIds) {
      if (id) affectedBlockIds.add(id);
    }
  }

  if (input.kind === "block-deleted") {
    for (const id of affectedBlockIds) {
      invalidateCachedBlockDetail(id, { clearPreview: true });
    }
    return;
  }

  if (
    input.kind === "channel-deleted" ||
    input.kind === "mirror-removed"
  ) {
    // Removing a channel or mirror can delete orphan blocks and alter backlinks
    clearBlockCache();
    return;
  }

  if (input.kind === "sync-completed") {
    clearCachedBlockDetails();
    return;
  }

  if (affectedBlockIds.size > 0) {
    for (const id of affectedBlockIds) {
      invalidateCachedBlockDetail(id);
    }
  } else if (
    input.kind === "connection-changed" ||
    input.kind === "channel-updated" ||
    input.kind === "mirror-updated"
  ) {
    clearCachedBlockDetails();
  }
}

/**
 * Emits a vault mutation event:
 * 1. Synchronously invalidates all relevant in-memory route & block caches.
 * 2. Dispatches a same-tab CustomEvent so every open modal, popover, and
 *    workspace re-indexes immediately with zero TTL lag.
 * 3. Broadcasts to any other open `loc.al` browser tabs via `BroadcastChannel`.
 */
export function emitVaultMutation(input: VaultMutationInput): VaultMutationEvent {
  applyVaultMutationCacheInvalidation(input);

  const event: VaultMutationEvent = {
    ...input,
    timestamp: Date.now(),
    sourceTabId: TAB_ID,
  };

  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent<VaultMutationEvent>(VAULT_MUTATION_EVENT_NAME, {
          detail: event,
        })
      );
    } catch {
      // Non-fatal in restricted environments
    }

    if (sharedBroadcastChannel) {
      try {
        sharedBroadcastChannel.postMessage(event);
      } catch {
        // Non-fatal if channel closed
      }
    } else if (typeof BroadcastChannel !== "undefined") {
      try {
        const transient = new BroadcastChannel(VAULT_BROADCAST_CHANNEL_NAME);
        transient.postMessage(event);
        transient.close();
      } catch {
        // Non-fatal in restricted environments
      }
    }
  }

  return event;
}

/**
 * Subscribes a listener to both same-tab and cross-tab vault mutation events
 * via a single ref-counted shared `BroadcastChannel`. Automatically applies
 * local cache invalidation once per incoming cross-tab event before notifying
 * all registered listeners, and closes the channel when the last subscriber
 * unsubscribes.
 */
export function subscribeVaultMutation(
  handler: VaultMutationListener
): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }

  subscribers.add(handler);
  attachSharedTransport();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscribers.delete(handler);
    detachSharedTransportIfIdle();
  };
}
