"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence } from "motion/react";
import {
  fetchAndCacheBlockDetail,
  invalidateCachedBlockDetail,
  setCachedBlockPreview,
} from "@/lib/block-cache";
import { resolveBlockPresentation } from "@/lib/block-media";
import { preloadImageUrl } from "@/lib/image-decode-cache";
import { toMediaUrl } from "@/lib/media-url";
import { buildCanonicalBlockId, buildLightboxHashUrl } from "@/lib/pagination";
import { subscribeVaultMutation } from "@/lib/vault-events";
import type { BlockSummary, DiscoveryFeedItem } from "@/lib/types";

const loadBlockLightbox = () =>
  import("@/components/BlockLightbox").then((m) => m.BlockLightbox);

const BlockLightbox = dynamic(loadBlockLightbox, {
  ssr: false,
  loading: () => null,
});

export interface OpenDiscoveryModalOptions {
  onMutated?: () => void;
  onDiscoveryPromoted?: (itemId: string, newBlockId: string) => void;
  initialPromotedIds?: Record<string, string>;
}

interface LightboxNavContextValue {
  siblingIds: string[];
  openBlockModal: (
    blockId: string,
    orderedSiblingIds?: string[],
    onMutated?: () => void,
    seedBlock?: BlockSummary
  ) => void;
  openDiscoveryModal: (
    items: DiscoveryFeedItem[],
    index: number,
    options?: OpenDiscoveryModalOptions
  ) => void;
  stepToBlock: (blockId: string) => void;
  closeBlockModal: () => void;
  notifyBlockMutated: () => void;
  clearLightboxNav: () => void;
}

type LightboxSession =
  | {
      kind: "local";
      blockId: string;
      openedFromPath: string;
    }
  | {
      kind: "discovery";
      items: DiscoveryFeedItem[];
      index: number;
      openedFromPath: string;
      promotedIds: Record<string, string>;
    };

interface LightboxHistoryState {
  locAlLightbox?: boolean;
  kind?: "local" | "discovery";
  blockId?: string;
  openedFromPath?: string;
}

const LightboxNavContext = createContext<LightboxNavContextValue | null>(null);

function warmBlockImageUrls(block: BlockSummary | null | undefined): void {
  if (!block) return;
  const presentation = resolveBlockPresentation(block);
  preloadImageUrl(presentation.previewImageUrl);
  if (
    presentation.lightboxImageUrl &&
    presentation.lightboxImageUrl !== presentation.previewImageUrl
  ) {
    preloadImageUrl(presentation.lightboxImageUrl);
  }
}

function prefetchNeighbors(blockId: string, siblingIds: string[]): void {
  const idx = siblingIds.indexOf(blockId);
  if (idx === -1) return;
  const prevId = idx > 0 ? siblingIds[idx - 1] : null;
  const nextId = idx < siblingIds.length - 1 ? siblingIds[idx + 1] : null;
  if (prevId) {
    void fetchAndCacheBlockDetail(prevId)
      .then((detail) => warmBlockImageUrls(detail))
      .catch(() => undefined);
  }
  if (nextId) {
    void fetchAndCacheBlockDetail(nextId)
      .then((detail) => warmBlockImageUrls(detail))
      .catch(() => undefined);
  }
}

function warmDiscoveryNeighbors(
  items: DiscoveryFeedItem[],
  index: number
): void {
  const candidates = [items[index - 1], items[index + 1]];
  for (const item of candidates) {
    if (!item) continue;
    const previewUrl =
      toMediaUrl(item.thumbPath) || item.remoteThumbUrl || null;
    const fullUrl =
      toMediaUrl(item.localFilePath) ||
      item.originalImageUrl ||
      previewUrl;
    preloadImageUrl(previewUrl);
    if (fullUrl && fullUrl !== previewUrl) {
      preloadImageUrl(fullUrl);
    }
  }
}

function pushOrReplaceLightboxHistory(
  state: LightboxHistoryState,
  canonicalId: string
): void {
  if (typeof window === "undefined") return;
  const targetUrl = buildLightboxHashUrl(
    window.location.pathname,
    window.location.search,
    canonicalId
  );
  const currentState = window.history.state as LightboxHistoryState | null;
  if (currentState?.locAlLightbox) {
    window.history.replaceState(state, "", targetUrl);
  } else {
    window.history.pushState(state, "", targetUrl);
  }
}

function clearLightboxHistoryEntry(): void {
  if (typeof window === "undefined") return;
  const state = window.history.state as LightboxHistoryState | null;
  if (state?.locAlLightbox || window.location.hash.startsWith("#block=")) {
    const cleanState =
      state && typeof state === "object"
        ? Object.fromEntries(
            Object.entries(state).filter(
              ([k]) =>
                k !== "locAlLightbox" &&
                k !== "kind" &&
                k !== "blockId" &&
                k !== "openedFromPath"
            )
          )
        : null;
    window.history.replaceState(
      cleanState && Object.keys(cleanState).length > 0 ? cleanState : null,
      "",
      `${window.location.pathname}${window.location.search}`
    );
  }
}

export function LightboxNavProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [siblingIds, setSiblingIds] = useState<string[]>([]);
  const [modalSession, setModalSession] = useState<LightboxSession | null>(
    null
  );
  const onMutatedRef = useRef<(() => void) | undefined>(undefined);
  const onDiscoveryPromotedRef = useRef<
    ((itemId: string, newBlockId: string) => void) | undefined
  >(undefined);
  const siblingIdsRef = useRef<string[]>([]);
  const modalSessionRef = useRef<LightboxSession | null>(null);
  const lastDiscoverySessionRef = useRef<
    Extract<LightboxSession, { kind: "discovery" }> | null
  >(null);

  useEffect(() => {
    siblingIdsRef.current = siblingIds;
  }, [siblingIds]);

  useEffect(() => {
    modalSessionRef.current = modalSession;
    if (modalSession?.kind === "discovery") {
      lastDiscoverySessionRef.current = modalSession;
    }
  }, [modalSession]);

  // Warm the BlockLightbox client chunk once while idle so the first block tap opens smoothly
  useEffect(() => {
    if (typeof window === "undefined") return;
    const warm = () => {
      void loadBlockLightbox().catch(() => undefined);
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(warm, { timeout: 1800 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warm, 900);
    return () => window.clearTimeout(timer);
  }, []);

  // Keep modal visible while on the originating pathname; clicking an internal
  // <Link> inside the lightbox to another route hides it immediately.
  const activeSession =
    modalSession && (!pathname || pathname === modalSession.openedFromPath)
      ? modalSession
      : null;

  const activeLocalBlockId =
    activeSession?.kind === "local" ? activeSession.blockId : null;

  // Sync browser Back/Forward with the query-preserving #block=<id> overlay
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as LightboxHistoryState | null;
      if (
        state?.locAlLightbox &&
        state.kind === "local" &&
        typeof state.blockId === "string"
      ) {
        setModalSession({
          kind: "local",
          blockId: state.blockId,
          openedFromPath: state.openedFromPath ?? window.location.pathname,
        });
      } else if (state?.locAlLightbox && state.kind === "discovery") {
        const cachedDiscovery = lastDiscoverySessionRef.current;
        const targetPath = state.openedFromPath ?? window.location.pathname;
        if (
          cachedDiscovery &&
          cachedDiscovery.openedFromPath === targetPath &&
          typeof state.blockId === "string"
        ) {
          const matchIdx = cachedDiscovery.items.findIndex((item) => {
            const canonical = buildCanonicalBlockId({
              localBlockId:
                item.localBlockId ??
                cachedDiscovery.promotedIds[item.id] ??
                null,
              arenaBlockId: item.arenaBlockId,
            });
            return canonical === state.blockId;
          });
          if (matchIdx >= 0) {
            setModalSession({
              ...cachedDiscovery,
              index: matchIdx,
            });
            return;
          }
        }
        // Discovery session is no longer in memory: close cleanly and strip stale hash
        setModalSession(null);
        clearLightboxHistoryEntry();
      } else if (!state?.locAlLightbox) {
        setModalSession(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Keep lightbox sibling carousel pruned and clean #block= history when active block is deleted
  useEffect(() => {
    return subscribeVaultMutation((event) => {
      if (event.kind === "block-deleted") {
        const deleted = new Set<string>();
        if (event.blockId) deleted.add(event.blockId);
        if (Array.isArray(event.blockIds)) {
          for (const id of event.blockIds) {
            if (id) deleted.add(id);
          }
        }
        if (deleted.size > 0) {
          setSiblingIds((prev) => {
            const next = prev.filter((id) => !deleted.has(id));
            return next.length === prev.length ? prev : next;
          });

          const current = modalSessionRef.current;
          const activeIdMatchesDeleted =
            (current?.kind === "local" && deleted.has(current.blockId)) ||
            (current?.kind === "discovery" &&
              (() => {
                const item = current.items[current.index];
                if (!item) return false;
                const localId =
                  item.localBlockId ?? current.promotedIds[item.id] ?? null;
                return Boolean(localId && deleted.has(localId));
              })());

          if (activeIdMatchesDeleted) {
            modalSessionRef.current = null;
            setModalSession(null);
            clearLightboxHistoryEntry();
          }
        }
      }
    });
  }, []);

  const openBlockModal = useCallback(
    (
      blockId: string,
      orderedSiblingIds?: string[],
      onMutated?: () => void,
      seedBlock?: BlockSummary
    ) => {
      if (seedBlock) {
        setCachedBlockPreview(seedBlock);
      }
      const nextSiblings =
        orderedSiblingIds && orderedSiblingIds.length > 0
          ? orderedSiblingIds
          : [blockId];
      setSiblingIds(nextSiblings);
      siblingIdsRef.current = nextSiblings;
      onMutatedRef.current = onMutated;
      onDiscoveryPromotedRef.current = undefined;

      const currentPath =
        pathname ||
        (typeof window !== "undefined" ? window.location.pathname : "/");

      // 0ms synchronous modal paint — preserves current pathname & ?searchParams!
      setModalSession({
        kind: "local",
        blockId,
        openedFromPath: currentPath,
      });

      pushOrReplaceLightboxHistory(
        {
          locAlLightbox: true,
          kind: "local",
          blockId,
          openedFromPath: currentPath,
        },
        blockId
      );

      // Immediately warm full detail cache + adjacent siblings in parallel
      void fetchAndCacheBlockDetail(blockId);
      prefetchNeighbors(blockId, nextSiblings);
    },
    [pathname]
  );

  const openDiscoveryModal = useCallback(
    (
      items: DiscoveryFeedItem[],
      index: number,
      options?: OpenDiscoveryModalOptions
    ) => {
      if (items.length === 0) return;
      const safeIndex = Math.max(0, Math.min(index, items.length - 1));
      const target = items[safeIndex];
      const currentPath =
        pathname ||
        (typeof window !== "undefined" ? window.location.pathname : "/");

      onMutatedRef.current = options?.onMutated;
      onDiscoveryPromotedRef.current = options?.onDiscoveryPromoted;

      const initialPromotedIds = options?.initialPromotedIds ?? {};
      setModalSession({
        kind: "discovery",
        items,
        index: safeIndex,
        openedFromPath: currentPath,
        promotedIds: initialPromotedIds,
      });

      const canonicalId = buildCanonicalBlockId({
        localBlockId:
          target.localBlockId ?? initialPromotedIds[target.id] ?? null,
        arenaBlockId: target.arenaBlockId,
      });
      if (canonicalId) {
        pushOrReplaceLightboxHistory(
          {
            locAlLightbox: true,
            kind: "discovery",
            blockId: canonicalId,
            openedFromPath: currentPath,
          },
          canonicalId
        );
      }
      warmDiscoveryNeighbors(items, safeIndex);
    },
    [pathname]
  );

  const stepToBlock = useCallback(
    (blockId: string) => {
      if (activeLocalBlockId !== null) {
        const openedFrom = activeSession?.openedFromPath ?? pathname ?? "/";
        setModalSession({
          kind: "local",
          blockId,
          openedFromPath: openedFrom,
        });
        if (typeof window !== "undefined") {
          window.history.replaceState(
            {
              locAlLightbox: true,
              kind: "local",
              blockId,
              openedFromPath: openedFrom,
            } satisfies LightboxHistoryState,
            "",
            buildLightboxHashUrl(
              window.location.pathname,
              window.location.search,
              blockId
            )
          );
        }
        void fetchAndCacheBlockDetail(blockId);
        prefetchNeighbors(blockId, siblingIdsRef.current);
        return;
      }
      router.replace(`/block/${encodeURIComponent(blockId)}`, {
        scroll: false,
      });
    },
    [activeLocalBlockId, activeSession?.openedFromPath, pathname, router]
  );

  const stepDiscoveryIndex = useCallback((nextIdx: number) => {
    setModalSession((prev) => {
      if (!prev || prev.kind !== "discovery") return prev;
      if (nextIdx < 0 || nextIdx >= prev.items.length) return prev;
      const target = prev.items[nextIdx];
      const canonicalId = target
        ? buildCanonicalBlockId({
            localBlockId:
              target.localBlockId ?? prev.promotedIds[target.id] ?? null,
            arenaBlockId: target.arenaBlockId,
          })
        : null;
      if (canonicalId && typeof window !== "undefined") {
        window.history.replaceState(
          {
            locAlLightbox: true,
            kind: "discovery",
            blockId: canonicalId,
            openedFromPath: prev.openedFromPath,
          } satisfies LightboxHistoryState,
          "",
          buildLightboxHashUrl(
            window.location.pathname,
            window.location.search,
            canonicalId
          )
        );
      }
      warmDiscoveryNeighbors(prev.items, nextIdx);
      return { ...prev, index: nextIdx };
    });
  }, []);

  const closeBlockModal = useCallback(() => {
    setModalSession(null);
    if (typeof window === "undefined") return;
    const state = window.history.state as LightboxHistoryState | null;
    if (state?.locAlLightbox) {
      window.history.back();
    } else if (window.location.hash.startsWith("#block=")) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`
      );
    }
  }, []);

  const dismissWithoutBack = useCallback(() => {
    setModalSession(null);
  }, []);

  const notifyBlockMutated = useCallback(() => {
    if (activeLocalBlockId) {
      invalidateCachedBlockDetail(activeLocalBlockId);
    }
    onMutatedRef.current?.();
  }, [activeLocalBlockId]);

  const clearLightboxNav = useCallback(() => {
    setModalSession(null);
    setSiblingIds([]);
    siblingIdsRef.current = [];
    onMutatedRef.current = undefined;
    onDiscoveryPromotedRef.current = undefined;
  }, []);

  const currentIndex = useMemo(
    () => (activeLocalBlockId ? siblingIds.indexOf(activeLocalBlockId) : -1),
    [activeLocalBlockId, siblingIds]
  );
  const prevId = currentIndex > 0 ? siblingIds[currentIndex - 1] : null;
  const nextId =
    currentIndex >= 0 && currentIndex < siblingIds.length - 1
      ? siblingIds[currentIndex + 1]
      : null;

  const activeDiscoveryItem =
    activeSession?.kind === "discovery" &&
    activeSession.index >= 0 &&
    activeSession.index < activeSession.items.length
      ? activeSession.items[activeSession.index]
      : null;

  const activeDiscoveryLocalId =
    activeSession?.kind === "discovery" && activeDiscoveryItem
      ? activeDiscoveryItem.localBlockId ??
        activeSession.promotedIds[activeDiscoveryItem.id] ??
        null
      : null;

  const value = useMemo<LightboxNavContextValue>(
    () => ({
      siblingIds,
      openBlockModal,
      openDiscoveryModal,
      stepToBlock,
      closeBlockModal,
      notifyBlockMutated,
      clearLightboxNav,
    }),
    [
      clearLightboxNav,
      closeBlockModal,
      notifyBlockMutated,
      openBlockModal,
      openDiscoveryModal,
      siblingIds,
      stepToBlock,
    ]
  );

  return (
    <LightboxNavContext.Provider value={value}>
      {children}
      <AnimatePresence>
        {activeLocalBlockId && (
          <BlockLightbox
            key="local-lightbox"
            blockId={activeLocalBlockId}
            mode="modal"
            onClose={closeBlockModal}
            onNavigate={dismissWithoutBack}
            onPrev={prevId ? () => stepToBlock(prevId) : undefined}
            onNext={nextId ? () => stepToBlock(nextId) : undefined}
            onBlockChanged={notifyBlockMutated}
            onBlockDeleted={(deletedId) => {
              invalidateCachedBlockDetail(deletedId, { clearPreview: true });
              onMutatedRef.current?.();
            }}
          />
        )}
        {activeSession?.kind === "discovery" && activeDiscoveryItem && (
          <BlockLightbox
            key="discovery-lightbox"
            blockId={activeDiscoveryLocalId}
            discoveryItem={activeDiscoveryLocalId ? null : activeDiscoveryItem}
            mode="modal"
            onClose={closeBlockModal}
            onNavigate={dismissWithoutBack}
            onPrev={
              activeSession.index > 0
                ? () => stepDiscoveryIndex(activeSession.index - 1)
                : undefined
            }
            onNext={
              activeSession.index < activeSession.items.length - 1
                ? () => stepDiscoveryIndex(activeSession.index + 1)
                : undefined
            }
            onBlockChanged={() => {
              if (activeDiscoveryLocalId) {
                invalidateCachedBlockDetail(activeDiscoveryLocalId);
              }
              onMutatedRef.current?.();
            }}
            onBlockDeleted={(deletedId) => {
              invalidateCachedBlockDetail(deletedId, { clearPreview: true });
              onMutatedRef.current?.();
            }}
            onDiscoveryPromoted={(newBlockId) => {
              const promotedItemId = activeDiscoveryItem.id;
              setModalSession((prev) =>
                prev?.kind === "discovery"
                  ? {
                      ...prev,
                      promotedIds: {
                        ...prev.promotedIds,
                        [promotedItemId]: newBlockId,
                      },
                    }
                  : prev
              );
              onDiscoveryPromotedRef.current?.(promotedItemId, newBlockId);
              onMutatedRef.current?.();
            }}
          />
        )}
      </AnimatePresence>
    </LightboxNavContext.Provider>
  );
}

export function useLightboxNav(): LightboxNavContextValue {
  const ctx = useContext(LightboxNavContext);
  const router = useRouter();

  return useMemo(() => {
    if (ctx) return ctx;
    return {
      siblingIds: [],
      openBlockModal: (blockId: string) => {
        router.push(`/block/${encodeURIComponent(blockId)}`, { scroll: false });
      },
      openDiscoveryModal: (items: DiscoveryFeedItem[], index: number) => {
        const target = items[index];
        const canonicalId = target
          ? buildCanonicalBlockId({
              localBlockId: target.localBlockId,
              arenaBlockId: target.arenaBlockId,
            })
          : null;
        if (canonicalId) {
          router.push(`/block/${encodeURIComponent(canonicalId)}`, {
            scroll: false,
          });
        }
      },
      stepToBlock: (blockId: string) => {
        router.replace(`/block/${encodeURIComponent(blockId)}`, {
          scroll: false,
        });
      },
      closeBlockModal: () => router.back(),
      notifyBlockMutated: () => undefined,
      clearLightboxNav: () => undefined,
    };
  }, [ctx, router]);
}
