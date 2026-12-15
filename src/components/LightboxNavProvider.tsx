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
import { usePathname, useRouter } from "next/navigation";
import { BlockLightbox } from "@/components/BlockLightbox";
import {
  fetchAndCacheBlockDetail,
  invalidateCachedBlockDetail,
  setCachedBlockPreview,
} from "@/lib/block-cache";
import type { BlockSummary } from "@/lib/types";

interface LightboxNavContextValue {
  siblingIds: string[];
  openBlockModal: (
    blockId: string,
    orderedSiblingIds?: string[],
    onMutated?: () => void,
    seedBlock?: BlockSummary
  ) => void;
  stepToBlock: (blockId: string) => void;
  closeBlockModal: () => void;
  notifyBlockMutated: () => void;
  clearLightboxNav: () => void;
}

const LightboxNavContext = createContext<LightboxNavContextValue | null>(null);

function prefetchNeighbors(blockId: string, siblingIds: string[]): void {
  const idx = siblingIds.indexOf(blockId);
  if (idx === -1) return;
  const prevId = idx > 0 ? siblingIds[idx - 1] : null;
  const nextId = idx < siblingIds.length - 1 ? siblingIds[idx + 1] : null;
  if (prevId) void fetchAndCacheBlockDetail(prevId);
  if (nextId) void fetchAndCacheBlockDetail(nextId);
}

export function LightboxNavProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [siblingIds, setSiblingIds] = useState<string[]>([]);
  const [modalSession, setModalSession] = useState<{
    blockId: string;
    openedFromPath: string;
  } | null>(null);
  const pushedHistoryRef = useRef(false);
  const onMutatedRef = useRef<(() => void) | undefined>(undefined);
  const siblingIdsRef = useRef<string[]>([]);

  useEffect(() => {
    siblingIdsRef.current = siblingIds;
  }, [siblingIds]);

  // Keep modal visible while on the originating path or any /block/* URL;
  // clicking an internal <Link> inside the lightbox to another route hides it immediately.
  const activeModalBlockId =
    modalSession &&
    (!pathname ||
      pathname === modalSession.openedFromPath ||
      pathname.startsWith("/block/"))
      ? modalSession.blockId
      : null;

  // Sync browser Back/Forward with the instant overlay URL
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as {
        locAlLightbox?: boolean;
        blockId?: string;
        openedFromPath?: string;
      } | null;
      if (state?.locAlLightbox && typeof state.blockId === "string") {
        setModalSession({
          blockId: state.blockId,
          openedFromPath: state.openedFromPath ?? window.location.pathname,
        });
        pushedHistoryRef.current = true;
      } else {
        setModalSession(null);
        pushedHistoryRef.current = false;
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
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

      const currentPath =
        pathname || (typeof window !== "undefined" ? window.location.pathname : "/");

      // 0ms synchronous modal paint — no Next.js RSC round-trip delay!
      setModalSession({ blockId, openedFromPath: currentPath });

      // Keep /block/[id] in the browser address bar for copying & Back button
      if (typeof window !== "undefined") {
        const targetUrl = `/block/${encodeURIComponent(blockId)}`;
        if (pushedHistoryRef.current) {
          window.history.replaceState(
            { locAlLightbox: true, blockId, openedFromPath: currentPath },
            "",
            targetUrl
          );
        } else {
          window.history.pushState(
            { locAlLightbox: true, blockId, openedFromPath: currentPath },
            "",
            targetUrl
          );
          pushedHistoryRef.current = true;
        }
      }

      // Immediately warm full detail cache + adjacent siblings in parallel
      void fetchAndCacheBlockDetail(blockId);
      prefetchNeighbors(blockId, nextSiblings);
    },
    [pathname]
  );

  const stepToBlock = useCallback(
    (blockId: string) => {
      if (activeModalBlockId !== null) {
        setModalSession((prev) => ({
          blockId,
          openedFromPath: prev?.openedFromPath ?? pathname ?? "/",
        }));
        if (typeof window !== "undefined") {
          window.history.replaceState(
            {
              locAlLightbox: true,
              blockId,
              openedFromPath: modalSession?.openedFromPath ?? pathname ?? "/",
            },
            "",
            `/block/${encodeURIComponent(blockId)}`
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
    [activeModalBlockId, modalSession?.openedFromPath, pathname, router]
  );

  const closeBlockModal = useCallback(() => {
    setModalSession(null);
    if (typeof window !== "undefined" && pushedHistoryRef.current) {
      pushedHistoryRef.current = false;
      window.history.back();
    }
  }, []);

  const notifyBlockMutated = useCallback(() => {
    if (activeModalBlockId) {
      invalidateCachedBlockDetail(activeModalBlockId);
    }
    onMutatedRef.current?.();
  }, [activeModalBlockId]);

  const clearLightboxNav = useCallback(() => {
    setModalSession(null);
    setSiblingIds([]);
    siblingIdsRef.current = [];
    pushedHistoryRef.current = false;
    onMutatedRef.current = undefined;
  }, []);

  const currentIndex = useMemo(
    () => (activeModalBlockId ? siblingIds.indexOf(activeModalBlockId) : -1),
    [activeModalBlockId, siblingIds]
  );
  const prevId = currentIndex > 0 ? siblingIds[currentIndex - 1] : null;
  const nextId =
    currentIndex >= 0 && currentIndex < siblingIds.length - 1
      ? siblingIds[currentIndex + 1]
      : null;

  const value = useMemo<LightboxNavContextValue>(
    () => ({
      siblingIds,
      openBlockModal,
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
      siblingIds,
      stepToBlock,
    ]
  );

  return (
    <LightboxNavContext.Provider value={value}>
      {children}
      {activeModalBlockId && (
        <BlockLightbox
          blockId={activeModalBlockId}
          mode="modal"
          onClose={closeBlockModal}
          onPrev={prevId ? () => stepToBlock(prevId) : undefined}
          onNext={nextId ? () => stepToBlock(nextId) : undefined}
          onBlockChanged={notifyBlockMutated}
          onBlockDeleted={(deletedId) => {
            invalidateCachedBlockDetail(deletedId);
            onMutatedRef.current?.();
          }}
        />
      )}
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
