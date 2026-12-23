"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { ConnectPopover } from "@/components/ConnectPopover";
import { CopyableSpecValue } from "@/components/CopyableSpecValue";
import {
  EditToggleModal,
  type EditToggleModalSection,
} from "@/components/EditToggleModal";
import { MarkdownProse } from "@/components/MarkdownProse";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import { ArchiveTreeViewer } from "@/components/viewers/ArchiveTreeViewer";
import { DataDocumentViewer } from "@/components/viewers/DataDocumentViewer";
import { EnhancedMediaPlayer } from "@/components/viewers/EnhancedMediaPlayer";
import { FontSpecimenViewer } from "@/components/viewers/FontSpecimenViewer";
import { InlinePdfViewer } from "@/components/viewers/InlinePdfViewer";
import { Model3DOrbitViewer } from "@/components/viewers/Model3DOrbitViewer";
import { ZoomPanImageStage } from "@/components/viewers/ZoomPanImageStage";
import type { BlockMediaInspectionResponse } from "@/app/api/blocks/[id]/inspect/route";
import {
  useDismissFloatingLayersOnOpen,
  useFullscreenOverlayRegistration,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import {
  fetchAndCacheBlockDetail,
  invalidateCachedBlockDetail,
  resolveInstantBlockDetail,
  setCachedBlockDetail,
} from "@/lib/block-cache";
import { resolveBlockPresentation } from "@/lib/block-media";
import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import {
  backdropVariants,
  glassModalVariants,
  lightboxCrossfadeVariants,
} from "@/lib/motion";
import { buildCanonicalBlockId } from "@/lib/pagination";
import { safeReadJson } from "@/lib/route-cache";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaSyncFeedback,
  BlockDetail,
  BridgeJobStatus,
  ChannelSummary,
  DiscoveryFeedItem,
  RemoteArenaChannelRef,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  emitVaultMutation,
  subscribeVaultMutation,
} from "@/lib/vault-events";

const VISIBILITY_ICON: Record<ChannelVisibility, ArenaIconName> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

const VISIBILITY_TEXT: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-closed-fg",
  private: "text-arena-private-fg",
};

function formatCompactDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatRelativeAge(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "less than a minute ago";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} ${diffMin === 1 ? "minute" : "minutes"} ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} ${diffHr === 1 ? "hour" : "hours"} ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} ${diffDay === 1 ? "day" : "days"} ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth} ${diffMonth === 1 ? "month" : "months"} ago`;
  const diffYear = Math.floor(diffMonth / 12);
  return `over ${diffYear} ${diffYear === 1 ? "year" : "years"} ago`;
}

function formatMonthYear(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
}

function formatSourceDisplay(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "Source";
  }
}

function formatFileSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

const SIDEBAR_WIDTH_STORAGE_KEY = "loc-al-block-sidebar-width";
const DEFAULT_SIDEBAR_WIDTH = 400;
const MIN_SIDEBAR_WIDTH = 300;
const MAX_SIDEBAR_WIDTH = 560;

function clampSidebarWidth(width: number): number {
  return Math.min(
    MAX_SIDEBAR_WIDTH,
    Math.max(MIN_SIDEBAR_WIDTH, Math.round(width))
  );
}

function subscribeToWideViewport(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const mql = window.matchMedia("(min-width: 521px)");
  mql.addEventListener("change", callback);
  return () => mql.removeEventListener("change", callback);
}

function getWideViewportSnapshot(): boolean {
  return window.matchMedia("(min-width: 521px)").matches;
}

function getWideViewportServerSnapshot(): boolean {
  return false;
}

const sidebarWidthListeners = new Set<() => void>();
let cachedSidebarWidth: number | null = null;

function readStoredSidebarWidth(): number {
  if (cachedSidebarWidth !== null) return cachedSidebarWidth;
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) {
        cachedSidebarWidth = clampSidebarWidth(parsed);
        return cachedSidebarWidth;
      }
    }
  } catch {
    // Ignore storage access restrictions
  }
  cachedSidebarWidth = DEFAULT_SIDEBAR_WIDTH;
  return DEFAULT_SIDEBAR_WIDTH;
}

function writeSidebarWidth(width: number, persist: boolean): void {
  const clamped = clampSidebarWidth(width);
  cachedSidebarWidth = clamped;
  if (persist && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage quota or access errors
    }
  }
  sidebarWidthListeners.forEach((listener) => listener());
}

function subscribeSidebarWidth(listener: () => void): () => void {
  sidebarWidthListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SIDEBAR_WIDTH_STORAGE_KEY) {
      cachedSidebarWidth = null;
      listener();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    sidebarWidthListeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export interface BlockLightboxProps {
  /** Local vault block UUID (omit when inspecting an ephemeral Discovery item). */
  blockId?: string | null;
  /** Optional ephemeral Discovery item to inspect in the exact same full-viewport Are.na modal. */
  discoveryItem?: DiscoveryFeedItem | null;
  mode?: "modal" | "page";
  onClose?: () => void;
  /** Invoked when an internal <Link> inside the lightbox navigates away (clears modal state without history.back()). */
  onNavigate?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  onBlockChanged?: () => void;
  onBlockDeleted?: (id: string) => void;
  onDiscoveryPromoted?: (newBlockId: string) => void;
}

export function BlockLightbox({
  blockId,
  discoveryItem,
  mode = "modal",
  onClose,
  onNavigate,
  onPrev,
  onNext,
  onBlockChanged,
  onBlockDeleted,
  onDiscoveryPromoted,
}: BlockLightboxProps) {
  useDismissFloatingLayersOnOpen(mode === "modal");
  useFullscreenOverlayRegistration(mode === "modal", "block-lightbox-modal");
  const { authenticated, arenaConnection, promptSignIn } = useAuth();
  const isEphemeralDiscovery = Boolean(!blockId && discoveryItem);

  const initialResolved = resolveInstantBlockDetail(
    isEphemeralDiscovery ? null : blockId
  );
  const [block, setBlock] = useState<BlockDetail | null>(initialResolved.detail);
  const [loadedBlockId, setLoadedBlockId] = useState<string | null>(
    initialResolved.detail && !initialResolved.isOptimistic ? blockId ?? null : null
  );
  const [healedMediaState, setHealedMediaState] = useState<{
    key: string;
    localMediaUrl: string | null;
    thumbMediaUrl: string | null;
    mimeType: string | null;
    fallbackMediaUrls: string[];
  } | null>(null);
  const [pdfHealSettledKey, setPdfHealSettledKey] = useState<string | null>(
    null
  );
  const [linkPreviewIdx, setLinkPreviewIdx] = useState<{
    key: string;
    index: number;
  }>({ key: "", index: 0 });
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const handleStepPrev = useCallback(() => {
    onPrev?.();
  }, [onPrev]);

  const handleStepNext = useCallback(() => {
    onNext?.();
  }, [onNext]);
  const loading =
    !isEphemeralDiscovery &&
    Boolean(blockId) &&
    !block &&
    loadedBlockId !== blockId &&
    !error;

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [metaSavedNotice, setMetaSavedNotice] = useState(false);
  const metaSavedTimerRef = useRef<number | null>(null);
  const copiedLinkTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const connectTriggerRef = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState<"connections" | "comments">(
    "connections"
  );

  // Ephemeral discovery connect state
  const [discChannels, setDiscChannels] = useState<ChannelSummary[]>([]);
  const [discSelectedIds, setDiscSelectedIds] = useState<string[]>([]);
  const [discQuery, setDiscQuery] = useState("");
  const [discConnecting, setDiscConnecting] = useState(false);
  const [discConnectMsg, setDiscConnectMsg] = useState<string | null>(null);
  const [discConnectErr, setDiscConnectErr] = useState<string | null>(null);
  const [discRemoteConnState, setDiscRemoteConnState] = useState<{
    key: string;
    channels: RemoteArenaChannelRef[];
  } | null>(null);

  const bridgeWriteEnabled = arenaConnection?.scope === "write";
  const [pushJob, setPushJob] = useState<BridgeJobStatus | null>(null);
  const [inspectionState, setInspectionState] = useState<{
    key: string;
    data: BlockMediaInspectionResponse | null;
  } | null>(null);
  const [stageZoomed, setStageZoomed] = useState(false);

  useEffect(() => {
    return () => {
      if (metaSavedTimerRef.current !== null) {
        window.clearTimeout(metaSavedTimerRef.current);
        metaSavedTimerRef.current = null;
      }
      if (copiedLinkTimerRef.current !== null) {
        window.clearTimeout(copiedLinkTimerRef.current);
        copiedLinkTimerRef.current = null;
      }
    };
  }, []);

  const layoutRef = useRef<HTMLDivElement>(null);
  const isWide = useSyncExternalStore(
    subscribeToWideViewport,
    getWideViewportSnapshot,
    getWideViewportServerSnapshot
  );
  const sidebarWidth = useSyncExternalStore(
    subscribeSidebarWidth,
    readStoredSidebarWidth,
    () => DEFAULT_SIDEBAR_WIDTH
  );
  const [isResizing, setIsResizing] = useState(false);
  const draggingPointerIdRef = useRef<number | null>(null);
  const layoutRightEdgeRef = useRef<number>(0);
  const dragRafIdRef = useRef<number | null>(null);
  const pendingDragWidthRef = useRef<number>(DEFAULT_SIDEBAR_WIDTH);

  const handleDividerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isWide || e.button !== 0) return;
      e.preventDefault();
      draggingPointerIdRef.current = e.pointerId;
      layoutRightEdgeRef.current =
        layoutRef.current?.getBoundingClientRect().right ?? window.innerWidth;
      const nextWidth = clampSidebarWidth(
        layoutRightEdgeRef.current - e.clientX
      );
      pendingDragWidthRef.current = nextWidth;
      layoutRef.current?.style.setProperty("--sidebar-width", `${nextWidth}px`);
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsResizing(true);
      document.body.style.userSelect = "none";
      document.body.style.cursor = "ew-resize";
    },
    [isWide]
  );

  const handleDividerPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (draggingPointerIdRef.current !== e.pointerId) return;
      e.preventDefault();
      pendingDragWidthRef.current = clampSidebarWidth(
        layoutRightEdgeRef.current - e.clientX
      );
      if (dragRafIdRef.current === null) {
        dragRafIdRef.current = window.requestAnimationFrame(() => {
          dragRafIdRef.current = null;
          layoutRef.current?.style.setProperty(
            "--sidebar-width",
            `${pendingDragWidthRef.current}px`
          );
        });
      }
    },
    []
  );

  const handleDividerPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (draggingPointerIdRef.current !== e.pointerId) return;
      draggingPointerIdRef.current = null;
      if (dragRafIdRef.current !== null) {
        window.cancelAnimationFrame(dragRafIdRef.current);
        dragRafIdRef.current = null;
      }
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const finalWidth = clampSidebarWidth(
        layoutRightEdgeRef.current - e.clientX
      );
      pendingDragWidthRef.current = finalWidth;
      layoutRef.current?.style.setProperty("--sidebar-width", `${finalWidth}px`);
      setIsResizing(false);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      writeSidebarWidth(finalWidth, true);
    },
    []
  );

  const handleDividerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isWide) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        writeSidebarWidth(sidebarWidth + 16, true);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        writeSidebarWidth(sidebarWidth - 16, true);
      } else if (e.key === "Home") {
        e.preventDefault();
        writeSidebarWidth(MIN_SIDEBAR_WIDTH, true);
      } else if (e.key === "End") {
        e.preventDefault();
        writeSidebarWidth(MAX_SIDEBAR_WIDTH, true);
      } else if (e.key === "0") {
        e.preventDefault();
        writeSidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
      }
    },
    [isWide, sidebarWidth]
  );

  useEffect(() => {
    return () => {
      if (dragRafIdRef.current !== null) {
        window.cancelAnimationFrame(dragRafIdRef.current);
        dragRafIdRef.current = null;
      }
      if (draggingPointerIdRef.current !== null) {
        draggingPointerIdRef.current = null;
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
    };
  }, []);

  const loadBlock = useCallback(() => {
    invalidateCachedBlockDetail(blockId);
    setReloadTick((t) => t + 1);
  }, [blockId]);

  // Live-refresh open BlockLightbox when connections, channels, or this block mutate elsewhere
  useEffect(() => {
    if (!blockId || isEphemeralDiscovery) return;
    return subscribeVaultMutation((event) => {
      if (
        event.kind === "channel-deleted" ||
        event.kind === "mirror-removed" ||
        event.kind === "channel-updated" ||
        event.kind === "sync-completed" ||
        (event.kind === "connection-changed" &&
          (!event.blockId || event.blockId === blockId)) ||
        (event.kind === "block-updated" && event.blockId === blockId)
      ) {
        invalidateCachedBlockDetail(blockId);
        setReloadTick((t) => t + 1);
      }
    });
  }, [blockId, isEphemeralDiscovery]);

  const lightboxRef = useRef<HTMLDivElement>(null);

  // Reference-counted scroll lock, Tab focus trap, and focus restore while modal is mounted
  useModalAccessibility({
    containerRef: lightboxRef,
    open: mode === "modal",
    onClose,
    closeOnEscape: false,
  });

  const activeItemKey = `${blockId ?? ""}|${discoveryItem?.id ?? ""}`;
  const [prevItemKey, setPrevItemKey] = useState(activeItemKey);
  if (prevItemKey !== activeItemKey) {
    setPrevItemKey(activeItemKey);
    const nextResolved = resolveInstantBlockDetail(
      isEphemeralDiscovery ? null : blockId
    );
    setBlock(nextResolved.detail);
    setLoadedBlockId(
      nextResolved.detail && !nextResolved.isOptimistic ? (blockId ?? null) : null
    );
    setError(null);
    setConnectOpen(false);
    setEditModalOpen(false);
    setActiveTab("connections");
    setCopiedLink(false);
    setDiscConnectMsg(null);
    setDiscConnectErr(null);
    setDiscSelectedIds([]);
    setDiscQuery("");
    setInspectionState(null);
    setStageZoomed(false);
  }

  useEffect(() => {
    if (!isEphemeralDiscovery || !connectOpen) return;
    let cancelled = false;
    fetch("/api/channels", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { channels?: ChannelSummary[] } | null) => {
        if (!cancelled && data?.channels) {
          setDiscChannels(data.channels);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isEphemeralDiscovery, connectOpen]);

  const discConnKey =
    isEphemeralDiscovery && typeof discoveryItem?.arenaBlockId === "number"
      ? `arena-${discoveryItem.arenaBlockId}`
      : null;

  useEffect(() => {
    if (!discConnKey) return;
    let cancelled = false;
    const controller = new AbortController();
    fetch(`/api/blocks/${encodeURIComponent(discConnKey)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? safeReadJson<{ block?: BlockDetail }>(res) : null))
      .then((payload) => {
        if (cancelled) return;
        setDiscRemoteConnState({
          key: discConnKey,
          channels: payload?.block?.remoteChannels ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setDiscRemoteConnState({ key: discConnKey, channels: [] });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [discConnKey]);

  const discRemoteChannels =
    discConnKey && discRemoteConnState?.key === discConnKey
      ? discRemoteConnState.channels
      : [];
  const discRemoteConnLoading = Boolean(
    discConnKey && discRemoteConnState?.key !== discConnKey
  );

  const pushJobId = pushJob?.jobId ?? null;
  const isPushActive =
    pushJob?.state === "waiting" ||
    pushJob?.state === "active" ||
    pushJob?.state === "delayed";

  useEffect(() => {
    if (!pushJobId || !isPushActive) {
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;
    let activeController: AbortController | null = null;

    const scheduleNext = () => {
      if (cancelled || document.hidden) return;
      timerId = window.setTimeout(() => {
        timerId = null;
        void pollOnce();
      }, 2000);
    };

    const pollOnce = async () => {
      if (cancelled || document.hidden) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      try {
        const res = await fetch(
          `/api/bridge/sync?jobId=${encodeURIComponent(pushJobId)}`,
          { cache: "no-store", signal: controller.signal }
        );
        if (cancelled) return;
        const data = res.ok
          ? await safeReadJson<{ job?: BridgeJobStatus }>(res)
          : null;
        if (cancelled) return;
        if (data?.job) {
          setPushJob(data.job);
          if (data.job.state === "completed") {
            loadBlock();
            onBlockChanged?.();
            return;
          }
          if (data.job.state === "failed") {
            return;
          }
        }
      } catch {
        // Ignore abort / transient poll errors
      }
      scheduleNext();
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.hidden) {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
      } else if (timerId === null) {
        void pollOnce();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      activeController?.abort();
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [pushJobId, isPushActive, loadBlock, onBlockChanged]);

  useEffect(() => {
    if (isEphemeralDiscovery || !blockId) return;
    let cancelled = false;

    const applyHydratedBlock = (hydrated: BlockDetail) => {
      setCachedBlockDetail(hydrated);
      setError(null);
      setBlock(hydrated);
      setLoadedBlockId(blockId);
    };

    const cached = resolveInstantBlockDetail(blockId);
    if (cached.detail && !cached.isOptimistic && reloadTick === 0) {
      applyHydratedBlock(cached.detail);
      return;
    }

    fetchAndCacheBlockDetail(blockId, { force: reloadTick > 0 })
      .then((hydrated) => {
        if (cancelled) return;
        if (!hydrated) {
          setError("Block not found.");
          setBlock(null);
          setLoadedBlockId(blockId);
          return;
        }
        applyHydratedBlock(hydrated);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to load block details.");
          setLoadedBlockId(blockId);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [blockId, isEphemeralDiscovery, reloadTick]);

  const currentItemKey = isEphemeralDiscovery
    ? discoveryItem?.id ?? ""
    : blockId ?? "";
  const activeHealedMedia =
    healedMediaState && healedMediaState.key === currentItemKey
      ? healedMediaState
      : null;

  const requestMediaHeal = useCallback(
    async (mode: "image" | "asset"): Promise<string[]> => {
      if (!currentItemKey) return [];
      const payload: {
        blockId?: string;
        discoveryItemId?: string;
        arenaBlockId?: number;
        mode: "image" | "asset";
      } = { mode };

      if (isEphemeralDiscovery && discoveryItem) {
        if (discoveryItem.discoveryItemId) {
          payload.discoveryItemId = discoveryItem.discoveryItemId;
        }
        if (typeof discoveryItem.arenaBlockId === "number") {
          payload.arenaBlockId = discoveryItem.arenaBlockId;
        }
      } else if (block) {
        if (!block.id.startsWith("arena-")) {
          payload.blockId = block.id;
        }
        if (typeof block.arenaBlockId === "number") {
          payload.arenaBlockId = block.arenaBlockId;
        }
      } else if (blockId && !blockId.startsWith("arena-")) {
        payload.blockId = blockId;
      }

      if (
        !payload.blockId &&
        !payload.discoveryItemId &&
        typeof payload.arenaBlockId !== "number"
      ) {
        return [];
      }

      try {
        const res = await fetch("/api/media/heal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          localMediaUrl?: string | null;
          thumbMediaUrl?: string | null;
          mimeType?: string | null;
          fallbackMediaUrls?: string[];
        };
        const fallbacks = Array.isArray(data.fallbackMediaUrls)
          ? data.fallbackMediaUrls.filter((u): u is string => isSafeHttpUrl(u))
          : [];
        setHealedMediaState({
          key: currentItemKey,
          localMediaUrl: data.localMediaUrl ?? null,
          thumbMediaUrl: data.thumbMediaUrl ?? null,
          mimeType: data.mimeType ?? null,
          fallbackMediaUrls: fallbacks,
        });
        return Array.from(
          new Set(
            [data.localMediaUrl, data.thumbMediaUrl, ...fallbacks].filter(
              (u): u is string => Boolean(u && u.trim())
            )
          )
        );
      } catch {
        return [];
      }
    },
    [block, blockId, currentItemKey, discoveryItem, isEphemeralDiscovery]
  );

  // Fetch deep inspection metadata (EXIF/ICC/megapixels, archive tree, CSV/JSON preview, local-only reason)
  // Now also supports ephemeral Explore Are.na items (`arena-<id>`) so EPUBs & archives inspect inline!
  const inspectableBlockId = (() => {
    if (isEphemeralDiscovery && discoveryItem) {
      if (
        typeof discoveryItem.arenaBlockId === "number" &&
        (discoveryItem.type === "Attachment" ||
          discoveryItem.type === "Image" ||
          discoveryItem.type === "Media")
      ) {
        return `arena-${discoveryItem.arenaBlockId}`;
      }
      return null;
    }
    if (
      block &&
      (block.localFilePath || block.arenaBlockId) &&
      (block.type === "Image" ||
        block.type === "Attachment" ||
        block.type === "Media")
    ) {
      return block.id;
    }
    return null;
  })();
  const inspectionKey = inspectableBlockId
    ? `${inspectableBlockId}:${reloadTick}`
    : null;
  const inspection =
    inspectionKey && inspectionState?.key === inspectionKey
      ? inspectionState.data
      : null;
  const inspectionLoading = Boolean(
    inspectionKey && inspectionState?.key !== inspectionKey
  );

  useEffect(() => {
    if (!inspectableBlockId || !inspectionKey) return;

    const controller = new AbortController();

    fetch(`/api/blocks/${encodeURIComponent(inspectableBlockId)}/inspect`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BlockMediaInspectionResponse | null) => {
        if (!controller.signal.aborted) {
          setInspectionState({ key: inspectionKey, data });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setInspectionState({ key: inspectionKey, data: null });
        }
      });

    return () => {
      controller.abort();
    };
  }, [inspectableBlockId, inspectionKey]);

  useEffect(() => {
    if (mode !== "modal") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (editModalOpen) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (e.key === "Escape") {
        if (connectOpen) {
          setConnectOpen(false);
        } else {
          onClose?.();
        }
      } else if (!isTyping && e.key === "ArrowLeft" && onPrev) {
        handleStepPrev();
      } else if (!isTyping && e.key === "ArrowRight" && onNext) {
        handleStepNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    mode,
    editModalOpen,
    connectOpen,
    onClose,
    onNext,
    onPrev,
    handleStepPrev,
    handleStepNext,
  ]);

  const handleMetaSaved = useCallback(
    (updated: BlockDetail) => {
      setBlock(updated);
      setEditModalOpen(false);
      setMetaSavedNotice(true);
      if (metaSavedTimerRef.current !== null) {
        window.clearTimeout(metaSavedTimerRef.current);
      }
      metaSavedTimerRef.current = window.setTimeout(() => {
        metaSavedTimerRef.current = null;
        setMetaSavedNotice(false);
      }, 1800);
      emitVaultMutation({
        kind: "block-updated",
        blockId: updated.id,
      });
      onBlockChanged?.();
    },
    [onBlockChanged]
  );

  const handleShieldUpdated = useCallback(
    (updated: BlockDetail) => {
      setBlock(updated);
      onBlockChanged?.();
    },
    [onBlockChanged]
  );

  const handleBlockDeletedFromModal = useCallback(
    (deletedId: string) => {
      setEditModalOpen(false);
      emitVaultMutation({
        kind: "block-deleted",
        blockId: deletedId,
      });
      onBlockDeleted?.(deletedId);
      onClose?.();
    },
    [onBlockDeleted, onClose]
  );

  const handleCommentPosted = useCallback(async () => {
    if (!block) return;
    emitVaultMutation({
      kind: "block-updated",
      blockId: block.id,
    });
    await loadBlock();
    onBlockChanged?.();
  }, [block, loadBlock, onBlockChanged]);

  const handleDeleteComment = async (commentId: string) => {
    if (!authenticated) {
      promptSignIn("delete a comment");
      return;
    }
    try {
      const res = await fetch(
        `/api/comments?id=${encodeURIComponent(commentId)}`,
        { method: "DELETE" }
      );
      if (res.status === 401) {
        promptSignIn("delete a comment");
        return;
      }
      if (res.ok) {
        emitVaultMutation({
          kind: "block-updated",
          blockId: block?.id ?? null,
        });
        await loadBlock();
        onBlockChanged?.();
      }
    } catch {
      setError("Network error while deleting comment.");
    }
  };

  const handleDisconnectBacklink = async (channelId: string) => {
    if (!block) return;
    if (!authenticated) {
      promptSignIn("disconnect this block from a channel");
      return;
    }
    try {
      const res = await fetch(
        `/api/connections?channelId=${encodeURIComponent(
          channelId
        )}&blockId=${encodeURIComponent(block.id)}`,
        { method: "DELETE" }
      );
      if (res.status === 401) {
        promptSignIn("disconnect this block from a channel");
        return;
      }
      if (res.ok) {
        const payload = await safeReadJson<{ arenaSync?: ArenaSyncFeedback }>(res);
        emitArenaSyncToast(payload.arenaSync);
        emitVaultMutation({
          kind: "connection-changed",
          channelId,
          blockId: block.id,
        });
        await loadBlock();
        onBlockChanged?.();
      }
    } catch {
      setError("Network error while disconnecting block.");
    }
  };

  const handlePromoteDiscovery = async (channelIds: string[]) => {
    if (!discoveryItem || channelIds.length === 0) return;
    if (!discoveryItem.discoveryItemId && !discoveryItem.arenaBlockId) return;
    if (!authenticated) {
      promptSignIn("connect this item to a channel");
      return;
    }
    setDiscConnecting(true);
    setDiscConnectErr(null);
    setDiscConnectMsg(null);
    try {
      if (discoveryItem.discoveryItemId) {
        const res = await fetch("/api/discovery/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            discoveryItemId: discoveryItem.discoveryItemId,
            channelIds,
          }),
        });
        const data = (await res.json()) as {
          blockId?: string;
          error?: string;
        };
        if (!res.ok || !data.blockId) {
          setDiscConnectErr(data.error ?? "Could not connect item.");
          return;
        }
        setDiscConnectMsg("Saved to archive.");
        setConnectOpen(false);
        setDiscSelectedIds([]);
        onDiscoveryPromoted?.(data.blockId);
        onBlockChanged?.();
        return;
      }

      const res = await fetch("/api/bridge/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          arenaBlockId: discoveryItem.arenaBlockId,
          localChannelIds: channelIds,
        }),
      });
      const data = (await res.json()) as {
        block?: { id?: string } | null;
        job?: BridgeJobStatus | null;
        arenaSync?: ArenaSyncFeedback;
        error?: string;
      };
      if (!res.ok) {
        setDiscConnectErr(data.error ?? "Could not connect Are.na block.");
        return;
      }
      emitArenaSyncToast(data.arenaSync);
      setDiscConnectMsg(
        data.block?.id
          ? "Saved to archive."
          : "Queued to mirror locally and connect."
      );
      setConnectOpen(false);
      setDiscSelectedIds([]);
      if (data.block?.id) {
        onDiscoveryPromoted?.(data.block.id);
      }
      onBlockChanged?.();
    } catch {
      setDiscConnectErr("Network error while connecting.");
    } finally {
      setDiscConnecting(false);
    }
  };

  const handleCreateAndPromoteDiscovery = async () => {
    const trimmed = discQuery.trim();
    if (!trimmed || discConnecting) return;
    if (!authenticated) {
      promptSignIn("create a channel and connect");
      return;
    }
    setDiscConnecting(true);
    setDiscConnectErr(null);
    try {
      const createRes = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed, visibility: "closed" }),
      });
      const createData = (await createRes.json()) as {
        channel?: ChannelSummary;
        error?: string;
      };
      if (!createRes.ok || !createData.channel) {
        setDiscConnectErr(createData.error ?? "Could not create channel.");
        setDiscConnecting(false);
        return;
      }
      setDiscChannels((prev) => [createData.channel!, ...prev]);
      setDiscQuery("");
      await handlePromoteDiscovery([createData.channel.id]);
    } catch {
      setDiscConnectErr("Network error while creating channel.");
      setDiscConnecting(false);
    }
  };

  // Unified display view for either local block or ephemeral Discovery item
  const blockPresentation = useMemo(() => {
    if (isEphemeralDiscovery && discoveryItem) {
      const effectiveLocal =
        activeHealedMedia?.localMediaUrl ||
        discoveryItem.localFilePath ||
        (discoveryItem.type === "Attachment"
          ? discoveryItem.attachmentUrl || null
          : null) ||
        discoveryItem.originalImageUrl ||
        discoveryItem.thumbPath ||
        discoveryItem.remoteThumbUrl ||
        null;
      const effectiveThumb =
        activeHealedMedia?.thumbMediaUrl ||
        discoveryItem.thumbPath ||
        discoveryItem.remoteThumbUrl ||
        null;
      return resolveBlockPresentation({
        type: discoveryItem.type,
        title: discoveryItem.title,
        descriptionMd: discoveryItem.descriptionMd,
        contentMd: discoveryItem.contentMd,
        sourceUrl: discoveryItem.sourceUrl,
        embedHtml: discoveryItem.embedHtml ?? null,
        localFilePath: effectiveLocal,
        thumbFilePath: effectiveThumb,
        mimeType: activeHealedMedia?.mimeType ?? discoveryItem.mimeType ?? null,
        linkedChannelId: null,
        linkedChannel: null,
      });
    }
    if (!block) return null;
    if (activeHealedMedia) {
      return resolveBlockPresentation({
        ...block,
        localFilePath: activeHealedMedia.localMediaUrl ?? block.localFilePath,
        thumbFilePath: activeHealedMedia.thumbMediaUrl ?? block.thumbFilePath,
        mimeType: activeHealedMedia.mimeType ?? block.mimeType,
      });
    }
    return resolveBlockPresentation(block);
  }, [activeHealedMedia, block, discoveryItem, isEphemeralDiscovery]);

  const displayType =
    blockPresentation?.effectiveType ??
    (isEphemeralDiscovery ? discoveryItem!.type : block?.type ?? "Block");
  const displayTitle = isEphemeralDiscovery
    ? discoveryItem!.title
    : block?.title ?? null;
  const displayDescription = isEphemeralDiscovery
    ? discoveryItem!.descriptionMd
    : block?.descriptionMd ?? null;
  const displayContent = isEphemeralDiscovery
    ? discoveryItem!.contentMd
    : block?.contentMd ?? null;
  const displayWebSnippet = isEphemeralDiscovery
    ? blockPresentation?.webSnippet ??
      discoveryItem!.contentMd ??
      discoveryItem!.descriptionMd ??
      null
    : blockPresentation?.webSnippet ?? displayContent ?? displayDescription ?? null;
  const displayAuthor = isEphemeralDiscovery
    ? discoveryItem!.authorName || discoveryItem!.authorSlug || "Are.na"
    : block?.authorFullName || block?.authorUsername || "local";
  const displayDate = isEphemeralDiscovery
    ? discoveryItem!.publishedAt
    : block?.createdAt ?? null;
  const displayMimeType =
    activeHealedMedia?.mimeType ??
    (isEphemeralDiscovery ? discoveryItem!.mimeType ?? null : block?.mimeType ?? null);

  const mirroredDate = (() => {
    if (
      isEphemeralDiscovery ||
      !block ||
      block.origin !== "arena_bridged" ||
      !block.localAddedAt ||
      !displayDate
    ) {
      return null;
    }
    const localMs = Date.parse(block.localAddedAt);
    const canonicalMs = Date.parse(displayDate);
    if (!Number.isFinite(localMs) || !Number.isFinite(canonicalMs)) {
      return null;
    }
    if (Math.abs(localMs - canonicalMs) <= 5 * 60 * 1000) {
      return null;
    }
    return block.localAddedAt;
  })();

  const originalMediaUrl =
    activeHealedMedia?.localMediaUrl ||
    blockPresentation?.originalMediaUrl ||
    (isEphemeralDiscovery
      ? toMediaUrl(discoveryItem!.localFilePath || discoveryItem!.thumbPath) ||
        (isSafeHttpUrl(discoveryItem!.attachmentUrl)
          ? discoveryItem!.attachmentUrl
          : null) ||
        (isSafeHttpUrl(discoveryItem!.originalImageUrl)
          ? discoveryItem!.originalImageUrl
          : null) ||
        (isSafeHttpUrl(discoveryItem!.remoteThumbUrl)
          ? discoveryItem!.remoteThumbUrl
          : null)
      : toMediaUrl(block?.localFilePath));

  const previewImageUrl =
    activeHealedMedia?.thumbMediaUrl ||
    blockPresentation?.previewImageUrl ||
    (isEphemeralDiscovery
      ? toMediaUrl(discoveryItem!.thumbPath) ||
        (isSafeHttpUrl(discoveryItem!.remoteThumbUrl)
          ? discoveryItem!.remoteThumbUrl
          : null) ||
        (isSafeHttpUrl(discoveryItem!.originalImageUrl)
          ? discoveryItem!.originalImageUrl
          : null)
      : toMediaUrl(block?.thumbFilePath || block?.localFilePath));

  const lightboxImageUrl = blockPresentation?.lightboxImageUrl ?? previewImageUrl;

  // Ordered fallback URLs (local thumb -> healed URLs -> Are.na CDN resolutions)
  const imageFallbackUrls = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const push = (candidate: string | null | undefined) => {
      if (!candidate || typeof candidate !== "string") return;
      const trimmed = candidate.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      ordered.push(trimmed);
    };
    push(previewImageUrl);
    if (activeHealedMedia) {
      push(activeHealedMedia.thumbMediaUrl);
      push(activeHealedMedia.localMediaUrl);
      for (const u of activeHealedMedia.fallbackMediaUrls) push(u);
    }
    if (isEphemeralDiscovery && discoveryItem) {
      push(toMediaUrl(discoveryItem.thumbPath));
      push(discoveryItem.originalImageUrl);
      push(discoveryItem.remoteThumbUrl);
      if (discoveryItem.fallbackMediaUrls) {
        for (const u of discoveryItem.fallbackMediaUrls) push(u);
      }
    } else if (block) {
      push(toMediaUrl(block.thumbFilePath));
      if (block.fallbackMediaUrls) {
        for (const u of block.fallbackMediaUrls) push(u);
      }
    }
    return ordered;
  }, [activeHealedMedia, block, discoveryItem, isEphemeralDiscovery, previewImageUrl]);

  const rawSourceUrl = isEphemeralDiscovery
    ? discoveryItem!.sourceUrl
    : blockPresentation?.safeSourceUrl ?? block?.sourceUrl;
  const safeSourceUrl = isSafeHttpUrl(rawSourceUrl) ? rawSourceUrl : null;

  const isLinkPdf = Boolean(
    displayType === "Link" &&
      (blockPresentation?.isPdfFile ||
        (safeSourceUrl && /\.pdf(?:$|\?|#)/i.test(safeSourceUrl)))
  );

  const effectivePdfSourceUrl = originalMediaUrl || (isLinkPdf ? safeSourceUrl : null);

  // Auto-heal remote S3/Are.na PDFs into local same-origin storage so inline rendering always works
  const pdfNeedsLocalHeal = Boolean(
    (displayType === "Attachment" || isLinkPdf) &&
      (blockPresentation?.isPdfFile || isLinkPdf) &&
      effectivePdfSourceUrl &&
      /^https?:\/\//i.test(effectivePdfSourceUrl) &&
      !activeHealedMedia?.localMediaUrl &&
      (isEphemeralDiscovery
        ? Boolean(discoveryItem?.discoveryItemId || discoveryItem?.arenaBlockId)
        : Boolean(block?.id || block?.arenaBlockId))
  );

  const isHealingPdf = Boolean(
    pdfNeedsLocalHeal &&
      currentItemKey &&
      pdfHealSettledKey !== currentItemKey
  );

  useEffect(() => {
    if (!pdfNeedsLocalHeal || !currentItemKey) return;
    let cancelled = false;
    const timerId = window.setTimeout(() => {
      void requestMediaHeal("asset").finally(() => {
        if (!cancelled) {
          setPdfHealSettledKey(currentItemKey);
        }
      });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [currentItemKey, pdfNeedsLocalHeal, requestMediaHeal]);

  const isEpubArchive = Boolean(
    blockPresentation?.isArchiveFile &&
      ((displayMimeType ?? "").toLowerCase() === "application/epub+zip" ||
        /\.epub(?:\?|$|#)/i.test(originalMediaUrl ?? "") ||
        /\.epub$/i.test((displayTitle ?? "").trim()))
  );

  const rawArenaUrl = isEphemeralDiscovery
    ? discoveryItem!.arenaBlockId
      ? `https://www.are.na/block/${discoveryItem!.arenaBlockId}`
      : null
    : block?.arenaSourceUrl ||
      (block?.arenaBlockId ? `https://www.are.na/block/${block.arenaBlockId}` : null);
  const arenaProvenanceUrl =
    (isEphemeralDiscovery
      ? Boolean(discoveryItem?.arenaBlockId)
      : Boolean(block && (block.origin === "arena_bridged" || block.arenaBlockId))) &&
    isSafeHttpUrl(rawArenaUrl)
      ? rawArenaUrl
      : null;

  const safeIframe = blockPresentation?.safeIframe ?? null;

  const filteredDiscChannels = useMemo(() => {
    const own = discChannels.filter((c) => c.isOwnChannel !== false);
    const q = discQuery.trim().toLowerCase();
    if (!q) return own;
    return own.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q)
    );
  }, [discChannels, discQuery]);

  const canEditBlock = Boolean(block && (block.canEdit ?? true));
  const canDeleteBlock = Boolean(block && (block.canDelete ?? true));
  const canShieldBlock = Boolean(
    block && (block.canShield ?? block.type !== "Channel")
  );
  const canPushBlock = Boolean(
    block &&
      bridgeWriteEnabled &&
      (block.canPushToArena ?? block.type !== "Channel")
  );
  const canOpenEditModal = Boolean(
    !isEphemeralDiscovery &&
      block &&
      (canEditBlock || canShieldBlock || canPushBlock || canDeleteBlock)
  );
  const isExternalArenaBlock = Boolean(
    !isEphemeralDiscovery && block?.ownership === "external_arena"
  );

  const isAutoHeightStageType =
    displayType === "Text" ||
    displayType === "Media" ||
    displayType === "Attachment" ||
    displayType === "Link" ||
    displayType === "Channel";
  const hasZoomPanImageStage =
    displayType === "Image" && Boolean(lightboxImageUrl || previewImageUrl);

  const statusItems: Array<{ label: string; tone?: "open" | "default" }> = [];
  if (block?.syncState === "archived_local_only") {
    statusItems.push({ label: "Archived locally" });
  } else if (block?.syncState === "local_only") {
    statusItems.push({ label: "Local master" });
  }
  if (block?.protectFromPrune) {
    statusItems.push({ label: "Shielded" });
  }
  if (metaSavedNotice) {
    statusItems.push({ label: "Saved", tone: "open" });
  }

  const resolvedWidth = inspection?.imageSpecs?.width ?? block?.width ?? null;
  const resolvedHeight = inspection?.imageSpecs?.height ?? block?.height ?? null;
  const resolvedMp =
    inspection?.imageSpecs?.megapixels ??
    (resolvedWidth && resolvedHeight
      ? Number(((resolvedWidth * resolvedHeight) / 1_000_000).toFixed(2))
      : null);
  const dimensionsLabel =
    resolvedWidth && resolvedHeight
      ? `${resolvedWidth} × ${resolvedHeight}${
          resolvedMp && resolvedMp >= 0.1 ? ` · ${resolvedMp} MP` : ""
        }`
      : null;

  const latestConnectionMonth =
    block && block.connections.length > 0
      ? formatMonthYear(block.connections[0].connectedAt)
      : "";

  const innerLayout = (
    <div
      ref={layoutRef}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as React.CSSProperties}
      className={cn(
        "relative w-full max-w-full min-w-0 overflow-x-hidden max-[520px]:block min-[521px]:flex min-[521px]:flex-row",
        mode === "modal"
          ? "h-full bg-transparent max-[520px]:overflow-y-auto min-[521px]:overflow-hidden"
          : "bg-arena-bg max-[520px]:min-h-[calc(100dvh-58px)] min-[521px]:h-[calc(100dvh-58px)] min-[521px]:overflow-hidden"
      )}
    >
      {/* Mobile Top-Left Navigation Strip (<= 520px): Exact Are.na order ×  <  > */}
      {mode === "modal" && (
        <div className="flex w-full max-w-full min-w-0 box-border items-center gap-6 bg-transparent px-4 py-3.5 min-[521px]:hidden">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
            >
              <X className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            disabled={!onPrev}
            onClick={() => onPrev?.()}
            aria-label="Previous block"
            className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg disabled:cursor-default disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!onNext}
            onClick={() => onNext?.()}
            aria-label="Next block"
            className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg disabled:cursor-default disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Left / Top Stage: Borderless Are.na Gallery Canvas */}
      <div
        onTouchStart={(e) => {
          if (
            e.touches.length > 1 ||
            stageZoomed ||
            blockPresentation?.isModel3dFile
          ) {
            touchStartRef.current = null;
            return;
          }
          const touch = e.touches[0];
          if (touch) {
            touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          }
        }}
        onTouchMove={(e) => {
          if (e.touches.length > 1) {
            touchStartRef.current = null;
          }
        }}
        onTouchEnd={(e) => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (
            !start ||
            e.touches.length > 0 ||
            mode !== "modal" ||
            stageZoomed ||
            blockPresentation?.isModel3dFile
          ) {
            return;
          }
          const touch = e.changedTouches[0];
          if (!touch) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            if (dx > 0 && onPrev) onPrev();
            else if (dx < 0 && onNext) onNext();
          }
        }}
        className={cn(
          "relative flex w-full max-w-full min-w-0 box-border flex-col items-center overflow-x-hidden bg-arena-bg min-[521px]:h-full min-[521px]:min-h-0 min-[521px]:max-h-none min-[521px]:flex-[2] min-[521px]:overflow-y-auto min-[521px]:px-12 min-[521px]:py-10",
          isAutoHeightStageType
            ? "max-[520px]:h-auto max-[520px]:min-h-0 max-[520px]:px-3 max-[520px]:py-3"
            : "max-[520px]:h-[50dvh] max-[520px]:min-h-[260px] max-[520px]:max-h-[520px] max-[520px]:px-3 max-[520px]:py-3"
        )}
      >
        {loading ? (
          <p className="my-auto text-xs text-arena-fg-muted">Loading...</p>
        ) : !isEphemeralDiscovery && (error || !block) ? (
          <p className="my-auto px-4 text-sm text-arena-private-fg">
            {error ?? "Block not found."}
          </p>
        ) : (
          <div
            className={cn(
              "flex w-full min-w-0 max-w-4xl flex-col items-center justify-center gap-3 min-[521px]:my-auto min-[521px]:gap-4",
              !isAutoHeightStageType && "max-[520px]:my-auto"
            )}
          >
            {/* IMAGE — lossless zoom/pan loupe with borderless Fit resting state */}
            {displayType === "Image" &&
              (lightboxImageUrl || previewImageUrl ? (
                <ZoomPanImageStage
                  src={lightboxImageUrl || previewImageUrl!}
                  previewSrc={previewImageUrl}
                  blurSrc={
                    blockPresentation?.lowResPreviewUrl ??
                    discoveryItem?.blurDataUrl ??
                    null
                  }
                  fallbackSrc={
                    previewImageUrl && previewImageUrl !== lightboxImageUrl
                      ? previewImageUrl
                      : null
                  }
                  fallbackSrcs={imageFallbackUrls}
                  downloadUrl={originalMediaUrl}
                  arenaUrl={arenaProvenanceUrl}
                  alt={block?.altText || displayTitle || "Image block"}
                  title={displayTitle}
                  mimeType={displayMimeType}
                  fileSizeBytes={block?.fileSizeBytes ?? null}
                  knownWidth={resolvedWidth}
                  knownHeight={resolvedHeight}
                  megapixels={resolvedMp}
                  isAnimated={blockPresentation?.isAnimatedImage}
                  chipLabel={blockPresentation?.attachmentChip}
                  onZoomStateChange={setStageZoomed}
                  onRequestHeal={() => requestMediaHeal("image")}
                />
              ) : (
                <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-8 py-12 text-center">
                  <ArenaIcon name="Asterisk" size={18} />
                  <p className="text-sm font-medium text-arena-fg">
                    {displayTitle || "Image block"}
                  </p>
                  {displayMimeType && (
                    <p className="arena-mono-axis text-xs text-arena-fg-muted">
                      {displayMimeType}
                    </p>
                  )}
                  {originalMediaUrl && (
                    <a
                      href={originalMediaUrl}
                      download={displayTitle || undefined}
                      className="mt-1 inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Download original</span>
                    </a>
                  )}
                </div>
              ))}

            {/* TEXT — archival reading sheet */}
            {displayType === "Text" && (
              <div className="w-full min-w-0 max-w-[58ch] box-border rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-6 py-7 min-[521px]:px-10 min-[521px]:py-10">
                <MarkdownProse content={displayContent || ""} />
              </div>
            )}

            {/* LINK */}
            {displayType === "Link" && (() => {
              if (isLinkPdf && effectivePdfSourceUrl) {
                return (
                  <div className="flex w-full max-w-4xl flex-col items-center gap-4 px-4 min-[521px]:px-0">
                    <InlinePdfViewer
                      url={effectivePdfSourceUrl}
                      title={displayTitle || "PDF Document"}
                      fileSizeBytes={block?.fileSizeBytes}
                      coverImageUrl={
                        previewImageUrl && previewImageUrl !== effectivePdfSourceUrl
                          ? previewImageUrl
                          : imageFallbackUrls.find((u) => u !== effectivePdfSourceUrl) ?? null
                      }
                      coverFallbackUrls={imageFallbackUrls.filter(
                        (u) => u !== effectivePdfSourceUrl
                      )}
                      arenaUrl={arenaProvenanceUrl}
                      healing={isHealingPdf}
                    />
                  </div>
                );
              }
              const linkIdx =
                linkPreviewIdx.key === currentItemKey ? linkPreviewIdx.index : 0;
              const linkPreviewSrc = imageFallbackUrls[linkIdx] ?? null;
              return (
                <div className="flex w-full max-w-2xl flex-col items-center gap-4 px-4 min-[521px]:px-0">
                  {linkPreviewSrc && (
                    <ProgressiveBlockImage
                      src={linkPreviewSrc}
                      blurSrc={
                        blockPresentation?.lowResPreviewUrl ??
                        discoveryItem?.blurDataUrl ??
                        null
                      }
                      alt={block?.altText || displayTitle || "Link preview"}
                      width={resolvedWidth ?? undefined}
                      height={resolvedHeight ?? undefined}
                      priority
                      containerClassName="h-auto w-auto max-w-full"
                      className="max-[520px]:max-h-[38dvh] h-auto w-auto max-w-full object-contain min-[521px]:max-h-[58dvh]"
                      onError={() =>
                        setLinkPreviewIdx({
                          key: currentItemKey,
                          index: linkIdx + 1,
                        })
                      }
                    />
                  )}
                  {displayWebSnippet && (
                    <div className="w-full max-w-[58ch] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-6 py-5">
                      <MarkdownProse content={displayWebSnippet} />
                    </div>
                  )}
                  {safeSourceUrl && (
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-full items-center gap-2 border-b border-arena-border pb-1 text-sm text-arena-fg hover:border-arena-fg"
                    >
                      <span className="truncate">{safeSourceUrl}</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </a>
                  )}
                </div>
              );
            })()}

            {/* MEDIA */}
            {displayType === "Media" && (
              <div className="flex w-full max-w-3xl flex-col items-center gap-4">
                {safeIframe ? (
                  <div className="aspect-video w-full overflow-hidden bg-arena-bg">
                    <iframe
                      src={safeIframe.src}
                      title={safeIframe.title}
                      className="h-full w-full border-0"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                      referrerPolicy="no-referrer"
                      loading="lazy"
                    />
                  </div>
                ) : originalMediaUrl && blockPresentation?.isVideoFile ? (
                  <EnhancedMediaPlayer
                    kind="video"
                    url={originalMediaUrl}
                    title={displayTitle || "Video"}
                    fileSizeBytes={block?.fileSizeBytes}
                    mimeType={displayMimeType}
                    posterUrl={
                      previewImageUrl && previewImageUrl !== originalMediaUrl
                        ? previewImageUrl
                        : null
                    }
                  />
                ) : originalMediaUrl && blockPresentation?.isAudioFile ? (
                  <EnhancedMediaPlayer
                    kind="audio"
                    url={originalMediaUrl}
                    title={displayTitle || "Audio"}
                    fileSizeBytes={block?.fileSizeBytes}
                    mimeType={displayMimeType}
                  />
                ) : previewImageUrl ? (
                  <ZoomPanImageStage
                    src={lightboxImageUrl || previewImageUrl}
                    previewSrc={previewImageUrl}
                    blurSrc={
                      blockPresentation?.lowResPreviewUrl ??
                      discoveryItem?.blurDataUrl ??
                      null
                    }
                    fallbackSrc={
                      previewImageUrl !== lightboxImageUrl ? previewImageUrl : null
                    }
                    fallbackSrcs={imageFallbackUrls}
                    downloadUrl={originalMediaUrl}
                    arenaUrl={arenaProvenanceUrl}
                    alt={block?.altText || displayTitle || "Media preview"}
                    title={displayTitle}
                    mimeType={displayMimeType}
                    knownWidth={resolvedWidth}
                    knownHeight={resolvedHeight}
                    megapixels={resolvedMp}
                    chipLabel={blockPresentation?.attachmentChip}
                    onZoomStateChange={setStageZoomed}
                    onRequestHeal={() => requestMediaHeal("image")}
                  />
                ) : null}

                {safeSourceUrl && (
                  <a
                    href={safeSourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    <span>Open original media</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            )}

            {/* ATTACHMENT — Specialized Native Viewers + Archival Fallback */}
            {displayType === "Attachment" && (
              <div className="flex w-full max-w-4xl flex-col items-center gap-4 px-4 min-[521px]:px-0">
                {originalMediaUrl && blockPresentation?.isPdfFile ? (
                  <InlinePdfViewer
                    url={originalMediaUrl}
                    title={displayTitle || "PDF Attachment"}
                    fileSizeBytes={block?.fileSizeBytes}
                    coverImageUrl={
                      previewImageUrl && previewImageUrl !== originalMediaUrl
                        ? previewImageUrl
                        : imageFallbackUrls.find((u) => u !== originalMediaUrl) ?? null
                    }
                    coverFallbackUrls={imageFallbackUrls.filter(
                      (u) => u !== originalMediaUrl
                    )}
                    arenaUrl={arenaProvenanceUrl}
                    healing={isHealingPdf}
                  />
                ) : originalMediaUrl && blockPresentation?.isVideoFile ? (
                  <EnhancedMediaPlayer
                    kind="video"
                    url={originalMediaUrl}
                    title={displayTitle || "Video attachment"}
                    fileSizeBytes={block?.fileSizeBytes}
                    mimeType={displayMimeType}
                  />
                ) : originalMediaUrl && blockPresentation?.isAudioFile ? (
                  <EnhancedMediaPlayer
                    kind="audio"
                    url={originalMediaUrl}
                    title={displayTitle || "Audio attachment"}
                    fileSizeBytes={block?.fileSizeBytes}
                    mimeType={displayMimeType}
                  />
                ) : originalMediaUrl && blockPresentation?.isFontFile ? (
                  <FontSpecimenViewer
                    url={originalMediaUrl}
                    title={displayTitle || "Font"}
                    mimeType={displayMimeType}
                    fileSizeBytes={block?.fileSizeBytes}
                  />
                ) : originalMediaUrl && blockPresentation?.isModel3dFile ? (
                  <Model3DOrbitViewer
                    url={originalMediaUrl}
                    title={displayTitle || "3D Model"}
                    fileName={block?.localFilePath ?? displayTitle}
                  />
                ) : blockPresentation?.isArchiveFile ? (
                  <ArchiveTreeViewer
                    archive={inspection?.archive ?? null}
                    loading={inspectionLoading}
                    title={displayTitle || "Archive"}
                    coverImageUrl={
                      previewImageUrl && previewImageUrl !== originalMediaUrl
                        ? previewImageUrl
                        : imageFallbackUrls.find((u) => u !== originalMediaUrl) ?? null
                    }
                    coverFallbackUrls={imageFallbackUrls.filter(
                      (u) => u !== originalMediaUrl
                    )}
                    arenaUrl={arenaProvenanceUrl}
                    isEpub={isEpubArchive}
                  />
                ) : blockPresentation?.isStructuredDataFile ? (
                  <DataDocumentViewer
                    data={inspection?.structuredData ?? null}
                    loading={inspectionLoading}
                    title={displayTitle || "Document"}
                    mimeType={displayMimeType}
                  />
                ) : previewImageUrl ? (
                  <ZoomPanImageStage
                    src={lightboxImageUrl || previewImageUrl}
                    previewSrc={previewImageUrl}
                    blurSrc={
                      blockPresentation?.lowResPreviewUrl ??
                      discoveryItem?.blurDataUrl ??
                      null
                    }
                    fallbackSrc={
                      previewImageUrl !== lightboxImageUrl ? previewImageUrl : null
                    }
                    fallbackSrcs={imageFallbackUrls}
                    downloadUrl={originalMediaUrl}
                    arenaUrl={arenaProvenanceUrl}
                    alt={block?.altText || displayTitle || "Attachment preview"}
                    title={displayTitle}
                    mimeType={displayMimeType}
                    knownWidth={resolvedWidth}
                    knownHeight={resolvedHeight}
                    megapixels={resolvedMp}
                    chipLabel={blockPresentation?.attachmentChip}
                    onZoomStateChange={setStageZoomed}
                    onRequestHeal={() => requestMediaHeal("image")}
                  />
                ) : (
                  <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-8 py-12 text-center">
                    <div className="flex items-center gap-2 text-arena-fg-muted">
                      <FileText className="h-5 w-5" aria-hidden="true" />
                      <span className="arena-mono-axis rounded-[2px] border border-arena-border px-1.5 py-0.5 text-[11px] font-medium uppercase text-arena-fg">
                        {blockPresentation?.attachmentChip || "FILE"}
                      </span>
                    </div>
                    <p className="arena-wrap-anywhere text-sm font-medium text-arena-fg">
                      {displayTitle || "Attachment"}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-arena-fg-muted">
                      {block?.fileSizeBytes ? (
                        <span className="arena-mono-axis">
                          {formatFileSize(block.fileSizeBytes)}
                        </span>
                      ) : null}
                      {block?.mimeType && (
                        <span className="arena-mono-axis text-arena-fg-subtle">
                          {block.mimeType}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {originalMediaUrl && !blockPresentation?.isPdfFile && (
                  <a
                    href={originalMediaUrl}
                    download={displayTitle || undefined}
                    className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Download original</span>
                  </a>
                )}
              </div>
            )}

            {/* NESTED CHANNEL */}
            {displayType === "Channel" && block?.linkedChannel && (
              <Link
                href={`/${encodeURIComponent(block.linkedChannel.ownerUsername)}/${encodeURIComponent(block.linkedChannel.slug)}`}
                onClick={() => onNavigate?.()}
                className={cn(
                  "mx-4 flex aspect-square w-full max-w-xs flex-col justify-between rounded-[var(--arena-radius-1)] border p-8 transition-opacity hover:opacity-85",
                  block.linkedChannel.visibility === "open" && "arena-channel-open",
                  block.linkedChannel.visibility === "closed" && "arena-channel-closed",
                  block.linkedChannel.visibility === "private" && "arena-channel-private"
                )}
              >
                <span className="inline-flex items-center gap-1.5 text-xs capitalize">
                  <ArenaIcon
                    name={VISIBILITY_ICON[block.linkedChannel.visibility]}
                    size={13}
                  />
                  <span>{block.linkedChannel.visibility}</span>
                </span>
                <div className="space-y-1.5">
                  <h3 className="text-xl font-medium">{block.linkedChannel.title}</h3>
                  <p className="arena-mono-axis text-xs opacity-75">
                    {block.linkedChannel.blockCount} blocks
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-xs">
                  <span>Open channel</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </Link>
            )}

            {/* Fallback when an image/link has no preview URL */}
            {displayType === "Image" && !previewImageUrl && (
              <p className="text-xs text-arena-fg-muted">Image unavailable</p>
            )}

            {/* Quiet file spec line (suppressed when ZoomPanImageStage renders its unified readout) */}
            {!hasZoomPanImageStage && block && (block.mimeType || block.fileSizeBytes) && (
              <p className="arena-mono-axis arena-wrap-anywhere hidden max-w-full px-4 text-center text-[11px] text-arena-fg-subtle min-[521px]:block">
                {[
                  dimensionsLabel,
                  block.mimeType,
                  block.fileSizeBytes ? formatFileSize(block.fileSizeBytes) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Draggable 1px Hairline Resize Divider (Desktop >= 521px only) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize block details sidebar"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        onPointerDown={handleDividerPointerDown}
        onPointerMove={handleDividerPointerMove}
        onPointerUp={handleDividerPointerUp}
        onPointerCancel={handleDividerPointerUp}
        onDoubleClick={() => writeSidebarWidth(DEFAULT_SIDEBAR_WIDTH, true)}
        onKeyDown={handleDividerKeyDown}
        className={cn(
          "relative hidden w-px shrink-0 cursor-ew-resize select-none transition-colors before:absolute before:inset-y-0 before:-left-[7px] before:w-[15px] before:content-[''] hover:bg-arena-focus focus-visible:bg-arena-focus min-[521px]:block",
          isResizing ? "bg-arena-focus" : "bg-arena-border"
        )}
      />

      {/* Right / Bottom Inspector Rail — Exact Are.na 520px responsive split & resizable width */}
      <aside
        style={
          isWide
            ? {
                width:
                  "min(var(--sidebar-width, 400px), calc(100% - 160px))",
              }
            : undefined
        }
        className="flex w-full max-w-full min-w-0 box-border shrink-0 flex-col overflow-x-hidden bg-arena-bg min-[521px]:h-full min-[521px]:overflow-y-auto"
      >
        {/* Desktop Top-Right Utility Bar (>= 521px): Exact Are.na <  >  × */}
        <div className="hidden w-full max-w-full min-w-0 box-border shrink-0 items-center justify-between gap-2 px-5 pt-3.5 pb-1 min-[521px]:flex">
          <span className="min-w-0 truncate text-[11px] text-arena-fg-subtle">
            {isEphemeralDiscovery ? `${displayType} · Explore` : ""}
          </span>
          {mode === "modal" && (
            <div className="flex shrink-0 items-center gap-3.5">
              <button
                type="button"
                disabled={!onPrev}
                onClick={handleStepPrev}
                aria-label="Previous block"
                className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg disabled:cursor-default disabled:opacity-30"
              >
                <ChevronLeft className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={!onNext}
                onClick={handleStepNext}
                aria-label="Next block"
                className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg disabled:cursor-default disabled:opacity-30"
              >
                <ChevronRight className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
              </button>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
                >
                  <X className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>

        {(block || isEphemeralDiscovery) && (
          <div className="flex w-full max-w-full min-w-0 flex-1 flex-col">
            {/* Section 1: Title, Description & Structured Metadata Table */}
            <div className="w-full max-w-full min-w-0 box-border space-y-2.5 px-4 pt-4 pb-3 min-[521px]:px-5 min-[521px]:pt-2.5">
              <h2 className="arena-wrap-anywhere min-w-0 text-[1.15rem] leading-[1.35] font-bold text-arena-fg">
                {displayTitle || `Untitled ${displayType}`}
              </h2>

                  {displayDescription ? (
                    <div className="arena-wrap-anywhere min-w-0 text-[0.9375rem] leading-[1.5] text-arena-fg-secondary">
                      <MarkdownProse content={displayDescription} />
                    </div>
                  ) : (
                    <p className="text-[0.875rem] leading-[1.4] text-arena-fg-subtle">
                      No description
                    </p>
                  )}

                  {block?.altText && (
                    <p className="arena-wrap-anywhere text-[0.85rem] leading-[1.4] text-arena-fg-muted">
                      {block.altText}
                    </p>
                  )}

                  {/* Structured Are.na <dl> Metadata Rows (content-first: By -> Added -> Source -> Specs -> Provenance -> Block ID) */}
                  <dl className="w-full min-w-0 pt-2">
                    <div className="flex items-baseline justify-between gap-4 border-b border-arena-border/60 py-1.5 text-[13px] leading-6 text-arena-fg-muted">
                      <dt className="shrink-0">By</dt>
                      <dd className="min-w-0 truncate text-right font-semibold text-arena-fg">
                        {(() => {
                          const authorProfileSlug = !isEphemeralDiscovery
                            ? (block?.authorUsername ?? null)
                            : (discoveryItem?.authorSlug ?? null);
                          return authorProfileSlug ? (
                            <Link
                              href={`/${encodeURIComponent(authorProfileSlug)}`}
                              onClick={() => onNavigate?.()}
                              className="hover:underline"
                            >
                              {displayAuthor}
                            </Link>
                          ) : (
                            displayAuthor
                          );
                        })()}
                      </dd>
                    </div>

                    {displayDate && (
                      <div className="flex items-baseline justify-between gap-4 border-b border-arena-border/60 py-1.5 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Added</dt>
                        <dd
                          title={formatCompactDate(displayDate)}
                          className="min-w-0 truncate text-right text-arena-fg-secondary"
                        >
                          {formatRelativeAge(displayDate)}
                        </dd>
                      </div>
                    )}

                    {block?.updatedAt && (
                      <div className="flex items-baseline justify-between gap-4 border-b border-arena-border/60 py-1.5 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Modified</dt>
                        <dd
                          title={formatCompactDate(block.updatedAt)}
                          className="min-w-0 truncate text-right text-arena-fg-secondary"
                        >
                          {formatRelativeAge(block.updatedAt)}
                        </dd>
                      </div>
                    )}

                    {mirroredDate && (
                      <div className="flex items-baseline justify-between gap-4 border-b border-arena-border/60 py-1.5 text-[13px] leading-6 text-arena-fg-muted/75">
                        <dt className="shrink-0">Mirrored</dt>
                        <dd
                          title={formatCompactDate(mirroredDate)}
                          className="arena-mono-axis min-w-0 truncate text-right text-arena-fg-muted/75"
                        >
                          {formatRelativeAge(mirroredDate)}
                        </dd>
                      </div>
                    )}

                    {safeSourceUrl && (
                      <div className="flex items-center justify-between gap-3 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Source</dt>
                        <dd className="flex min-w-0 items-center justify-end gap-1.5 text-right font-semibold text-arena-fg">
                          <CopyableSpecValue
                            value={safeSourceUrl}
                            displayText={formatSourceDisplay(safeSourceUrl)}
                            label="Source URL"
                            className="font-semibold text-arena-fg"
                          />
                          <a
                            href={safeSourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Open source URL in new tab"
                            className="shrink-0 p-0.5 text-arena-fg-subtle transition-colors hover:text-arena-fg"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        </dd>
                      </div>
                    )}

                    {dimensionsLabel && (
                      <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Dimensions</dt>
                        <dd className="flex min-w-0 justify-end">
                          <CopyableSpecValue
                            value={dimensionsLabel}
                            label="Dimensions"
                            className="arena-mono-axis text-arena-fg-secondary"
                          />
                        </dd>
                      </div>
                    )}

                    {block?.fileSizeBytes && (
                      <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Size</dt>
                        <dd className="flex min-w-0 justify-end">
                          <CopyableSpecValue
                            value={formatFileSize(block.fileSizeBytes)}
                            label="File size"
                            className="arena-mono-axis text-arena-fg-secondary"
                          />
                        </dd>
                      </div>
                    )}

                    {/* EXIF, Color Profile & Technical Specs (hairline <dl> rows, hover-reveal & click-to-copy) */}
                    {inspection?.imageSpecs && (() => {
                      const specs = inspection.imageSpecs;
                      const colorLabel = [
                        specs.iccProfile || specs.colorSpace,
                        specs.bitDepth ? `${specs.bitDepth}-bit` : null,
                        specs.channels ? `${specs.channels}ch` : null,
                        specs.densityDpi ? `${Math.round(specs.densityDpi)} DPI` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      const cameraLabel = [specs.cameraMake, specs.cameraModel]
                        .filter(Boolean)
                        .reduce<string[]>((acc, part) => {
                          if (
                            acc.length > 0 &&
                            part!.toLowerCase().startsWith(acc[0].toLowerCase())
                          ) {
                            return [part!];
                          }
                          acc.push(part!);
                          return acc;
                        }, [])
                        .join(" ");
                      const exposureLabel = [
                        specs.focalLength,
                        specs.aperture,
                        specs.exposureTime,
                        specs.iso ? `ISO ${specs.iso}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ");

                      return (
                        <>
                          {colorLabel && (
                            <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                              <dt className="shrink-0">Color</dt>
                              <dd className="flex min-w-0 justify-end">
                                <CopyableSpecValue
                                  value={colorLabel}
                                  label="Color profile"
                                  className="arena-mono-axis text-arena-fg-secondary"
                                />
                              </dd>
                            </div>
                          )}
                          {cameraLabel && (
                            <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                              <dt className="shrink-0">Camera</dt>
                              <dd className="flex min-w-0 justify-end">
                                <CopyableSpecValue
                                  value={cameraLabel}
                                  label="Camera"
                                  className="text-arena-fg-secondary"
                                />
                              </dd>
                            </div>
                          )}
                          {specs.lensModel && (
                            <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                              <dt className="shrink-0">Lens</dt>
                              <dd className="flex min-w-0 justify-end">
                                <CopyableSpecValue
                                  value={specs.lensModel}
                                  label="Lens"
                                  className="text-arena-fg-secondary"
                                />
                              </dd>
                            </div>
                          )}
                          {exposureLabel && (
                            <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                              <dt className="shrink-0">Exposure</dt>
                              <dd className="flex min-w-0 justify-end">
                                <CopyableSpecValue
                                  value={exposureLabel}
                                  label="Exposure"
                                  className="arena-mono-axis text-arena-fg-secondary"
                                />
                              </dd>
                            </div>
                          )}
                          {specs.capturedAt && (
                            <div className="flex items-center justify-between gap-4 border-b border-arena-border/60 py-1 text-[13px] leading-6 text-arena-fg-muted">
                              <dt className="shrink-0">Captured</dt>
                              <dd className="flex min-w-0 justify-end">
                                <CopyableSpecValue
                                  value={specs.capturedAt}
                                  label="Captured"
                                  className="arena-mono-axis text-arena-fg-secondary"
                                />
                              </dd>
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {arenaProvenanceUrl && (
                      <div className="flex items-baseline justify-between gap-4 border-b border-arena-border/60 py-1.5 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Are.na</dt>
                        <dd className="min-w-0 truncate text-right text-arena-fg-secondary">
                          <a
                            href={arenaProvenanceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:text-arena-fg hover:underline"
                          >
                            View original ↗
                          </a>
                        </dd>
                      </div>
                    )}

                    {statusItems.length > 0 && (
                      <div className="flex items-baseline justify-between gap-4 border-b border-arena-border/60 py-1.5 text-[13px] leading-6 text-arena-fg-muted">
                        <dt className="shrink-0">Status</dt>
                        <dd className="min-w-0 truncate text-right text-arena-fg-secondary">
                          {statusItems.map((item, index) => (
                            <React.Fragment key={item.label}>
                              {index > 0 && (
                                <span aria-hidden="true" className="mx-1 text-arena-fg-subtle">
                                  ·
                                </span>
                              )}
                              <span
                                className={
                                  item.tone === "open"
                                    ? "text-arena-open-fg"
                                    : undefined
                                }
                              >
                                {item.label}
                              </span>
                            </React.Fragment>
                          ))}
                        </dd>
                      </div>
                    )}

                    {(() => {
                      const canonicalId = buildCanonicalBlockId({
                        localBlockId: block?.id ?? discoveryItem?.localBlockId,
                        arenaBlockId:
                          block?.arenaBlockId ?? discoveryItem?.arenaBlockId,
                      });
                      if (!canonicalId) return null;
                      const shortId =
                        canonicalId.length > 18
                          ? `${canonicalId.slice(0, 8)}…${canonicalId.slice(-4)}`
                          : canonicalId;
                      return (
                        <div className="flex items-baseline justify-between gap-3 border-b border-arena-border/60 py-1.5 text-xs leading-6 text-arena-fg-muted">
                          <dt className="shrink-0">Block ID</dt>
                          <dd className="flex min-w-0 items-center gap-2 text-right">
                            <span
                              title={canonicalId}
                              className="arena-mono-axis truncate text-xs text-arena-fg-secondary"
                            >
                              {shortId}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (typeof window === "undefined") return;
                                const permalink = `${window.location.origin}/block/${encodeURIComponent(canonicalId)}`;
                                void navigator.clipboard
                                  .writeText(permalink)
                                  .then(() => {
                                    setCopiedLink(true);
                                    if (copiedLinkTimerRef.current !== null) {
                                      window.clearTimeout(copiedLinkTimerRef.current);
                                    }
                                    copiedLinkTimerRef.current = window.setTimeout(
                                      () => {
                                        copiedLinkTimerRef.current = null;
                                        setCopiedLink(false);
                                      },
                                      1800
                                    );
                                  })
                                  .catch(() => undefined);
                              }}
                              title="Copy internal link to this block"
                              className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs text-arena-fg-muted transition-colors hover:text-arena-fg"
                            >
                              {copiedLink ? (
                                <>
                                  <Check
                                    className="h-3 w-3 text-arena-open-fg"
                                    aria-hidden="true"
                                  />
                                  <span className="text-arena-open-fg">
                                    Copied
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Link2
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  <span>Copy link</span>
                                </>
                              )}
                            </button>
                          </dd>
                        </div>
                      );
                    })()}
                  </dl>

                  {inspection?.localOnlyReason && (
                    <p className="pt-1 text-xs leading-snug text-arena-fg-muted">
                      Local master · Not synced to Are.na ({inspection.localOnlyReason})
                    </p>
                  )}

                  {isExternalArenaBlock && block && (
                    <p className="pt-1 text-xs text-arena-fg-muted">
                      Created by{" "}
                      <Link
                        href={`/${encodeURIComponent(block.authorUsername)}`}
                        onClick={() => onNavigate?.()}
                        className="font-medium text-arena-fg-secondary hover:text-arena-fg hover:underline"
                      >
                        @{block.authorUsername}
                      </Link>{" "}
                      on Are.na · Read-only source
                    </p>
                  )}
            </div>

            {/* Section 2: Bordered Are.na Action Box ([ Connect → ] + [ Edit ]) */}
            <div className="relative w-full max-w-full min-w-0 box-border px-4 py-2.5 min-[521px]:px-5">
              <div className="flex w-full min-w-0 box-border items-center justify-between gap-2.5 rounded-[var(--arena-radius-1)] border border-arena-border px-3 py-2.5">
                <button
                  ref={connectTriggerRef}
                  type="button"
                  data-connect-trigger="true"
                  onClick={() => {
                    setConnectOpen((prev) => !prev);
                  }}
                  className="inline-flex h-[34px] cursor-pointer items-center gap-2 rounded-[var(--arena-radius-1)] border border-transparent bg-arena-surface px-4 text-[0.875rem] font-bold text-arena-fg transition-colors hover:border-arena-border-strong max-[520px]:h-[40px]"
                >
                  <span>Connect</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </button>

                {canOpenEditModal && block && (
                  <button
                    type="button"
                    onClick={() => {
                      setConnectOpen(false);
                      if (!authenticated) {
                        promptSignIn("edit block settings");
                        return;
                      }
                      setError(null);
                      setEditModalOpen(true);
                    }}
                    aria-haspopup="dialog"
                    aria-expanded={editModalOpen}
                    className="inline-flex h-[34px] cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg max-[520px]:h-[40px]"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit</span>
                  </button>
                )}
              </div>

              {discConnectMsg && (
                <p className="mt-2 text-xs text-arena-open-fg">{discConnectMsg}</p>
              )}
              {discConnectErr && (
                <p className="mt-2 text-xs text-arena-private-fg">{discConnectErr}</p>
              )}

              {/* Local Block ConnectPopover anchored cleanly inside rail width */}
              {!isEphemeralDiscovery && block && connectOpen && (
                <div className="mt-2 w-full max-w-full min-w-0">
                  <ConnectPopover
                    blockId={block.id}
                    blockTitle={block.title}
                    open={connectOpen}
                    surface="matte"
                    triggerRef={connectTriggerRef}
                    onClose={() => setConnectOpen(false)}
                    onConnectionsChanged={() => {
                      void loadBlock();
                      onBlockChanged?.();
                    }}
                    className="w-full shadow-none"
                  />
                </div>
              )}

              {/* Ephemeral Discovery Inline Channel Picker */}
              {isEphemeralDiscovery && connectOpen && (
                <div className="mt-2 w-full max-w-full min-w-0 box-border rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg">
                  <div className="border-b border-arena-border px-2.5 py-2">
                    <input
                      type="text"
                      value={discQuery}
                      onChange={(e) => setDiscQuery(e.target.value)}
                      placeholder="Filter or create channel..."
                      aria-label="Filter channels"
                      className="w-full bg-transparent text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:outline-none"
                    />
                  </div>
                  <div
                    className={cn(
                      "py-1",
                      filteredDiscChannels.length > 16 &&
                        "max-h-72 overflow-y-auto"
                    )}
                  >
                    {filteredDiscChannels.length === 0 ? (
                      <p className="px-3 py-3 text-xs text-arena-fg-muted">
                        No matching channels.
                      </p>
                    ) : (
                      filteredDiscChannels.map((ch) => {
                        const checked = discSelectedIds.includes(ch.id);
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() =>
                              setDiscSelectedIds((prev) =>
                                prev.includes(ch.id)
                                  ? prev.filter((id) => id !== ch.id)
                                  : [...prev, ch.id]
                              )
                            }
                            className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-arena-surface"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                className={cn(
                                  "flex h-3.5 w-3.5 shrink-0 items-center justify-center border",
                                  checked
                                    ? "border-arena-fg bg-arena-fg text-arena-bg"
                                    : "border-arena-border-strong text-transparent"
                                )}
                              >
                                <Check className="h-2.5 w-2.5" />
                              </span>
                              <span className={cn("truncate font-medium", VISIBILITY_TEXT[ch.visibility])}>
                                {ch.title}
                              </span>
                            </span>
                            <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
                              {ch.blockCount}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                  {discQuery.trim().length > 0 && (
                    <div className="border-t border-arena-border p-2">
                      <button
                        type="button"
                        disabled={discConnecting}
                        onClick={() => void handleCreateAndPromoteDiscovery()}
                        className="flex w-full cursor-pointer items-center justify-center gap-1.5 border border-arena-border bg-arena-surface px-2.5 py-1.5 text-xs text-arena-fg hover:border-arena-border-strong"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="truncate">
                          Create &ldquo;{discQuery.trim()}&rdquo; &amp; connect
                        </span>
                      </button>
                    </div>
                  )}
                  {discSelectedIds.length > 0 && (
                    <div className="flex justify-end border-t border-arena-border p-2">
                      <button
                        type="button"
                        disabled={discConnecting}
                        onClick={() => void handlePromoteDiscovery(discSelectedIds)}
                        className="cursor-pointer border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                      >
                        {discConnecting
                          ? "Connecting..."
                          : `Save to ${discSelectedIds.length} channel${discSelectedIds.length === 1 ? "" : "s"}`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Section 3: Exact Are.na Two-Tab Bar (Connections [N] | Comments) */}
            {!isEphemeralDiscovery && block && (() => {
              const localSlugKeys = new Set(
                block.connections.map(
                  (c) => `${c.ownerUsername.toLowerCase()}/${c.slug.toLowerCase()}`
                )
              );
              const localSlugsOnly = new Set(
                block.connections.map((c) => c.slug.toLowerCase())
              );
              const dedupedRemoteChannels = (block.remoteChannels ?? []).filter((remote) => {
                const slugLower = remote.slug.toLowerCase();
                if (remote.ownerUsername) {
                  return !localSlugKeys.has(
                    `${remote.ownerUsername.toLowerCase()}/${slugLower}`
                  );
                }
                return !localSlugsOnly.has(slugLower);
              });
              const totalConnectionCount =
                block.connections.length + dedupedRemoteChannels.length;

              return (
                <div className="mt-2 flex w-full max-w-full min-w-0 flex-1 flex-col">
                  <div
                    role="tablist"
                    aria-label="Block connections and comments"
                    className="grid w-full max-w-full min-w-0 grid-cols-2 border-b border-arena-border px-4 min-[521px]:px-5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "connections"}
                      onClick={() => setActiveTab("connections")}
                      className={cn(
                        "-mb-px flex cursor-pointer items-center justify-center gap-1.5 border-b-2 py-2.5 text-[13px] transition-colors",
                        activeTab === "connections"
                          ? "border-arena-fg font-semibold text-arena-fg"
                          : "border-transparent text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      <span>Connections</span>
                      <span className="arena-mono-axis rounded-[2px] bg-arena-surface px-1.5 py-0.5 text-[11px] font-medium text-arena-fg-secondary">
                        {totalConnectionCount}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "comments"}
                      onClick={() => setActiveTab("comments")}
                      className={cn(
                        "-mb-px flex cursor-pointer items-center justify-center gap-1.5 border-b-2 py-2.5 text-[13px] transition-colors",
                        activeTab === "comments"
                          ? "border-arena-fg font-semibold text-arena-fg"
                          : "border-transparent text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      <span>Comments</span>
                      {block.comments.length > 0 && (
                        <span className="arena-mono-axis rounded-[2px] bg-arena-surface px-1.5 py-0.5 text-[11px] font-medium text-arena-fg-secondary">
                          {block.comments.length}
                        </span>
                      )}
                    </button>
                  </div>

                  {/* Tab Panel Content with Mobile Safe-Area Clearance */}
                  <div className="w-full max-w-full min-w-0 box-border px-4 pt-4 pb-[max(3.5rem,env(safe-area-inset-bottom))] min-[521px]:px-5 min-[521px]:pb-5">
                    {activeTab === "connections" ? (
                      <div className="space-y-4">
                        <div className="flex items-baseline justify-between gap-2 text-[13px]">
                          <h3 className="font-semibold text-arena-fg">
                            All connections
                          </h3>
                          {latestConnectionMonth && (
                            <span className="text-xs text-arena-fg-muted">
                              {latestConnectionMonth}
                            </span>
                          )}
                        </div>

                        {totalConnectionCount === 0 ? (
                          <p className="text-xs text-arena-fg-muted">
                            No connections yet.
                          </p>
                        ) : (
                          <ul className="space-y-2.5">
                            {block.connections.map((conn) => (
                              <li
                                key={conn.connectionId}
                                className={cn(
                                  "group flex h-[46px] min-w-0 items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border px-3 text-[13px] transition-opacity max-[520px]:h-[50px]",
                                  conn.visibility === "open" && "arena-channel-open",
                                  conn.visibility === "closed" && "arena-channel-closed",
                                  conn.visibility === "private" && "arena-channel-private"
                                )}
                              >
                                <Link
                                  href={`/${encodeURIComponent(conn.ownerUsername)}/${encodeURIComponent(conn.slug)}`}
                                  onClick={() => onNavigate?.()}
                                  className="flex min-w-0 flex-1 items-center justify-between gap-3 hover:underline"
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate font-medium">
                                      {conn.title}
                                    </span>
                                    <span className="arena-mono-axis shrink-0 text-xs opacity-70">
                                      {conn.blockCount}
                                    </span>
                                  </span>
                                  <span className="max-w-[40%] shrink-0 truncate text-xs opacity-90">
                                    {conn.ownerUsername}
                                  </span>
                                </Link>
                                {!(
                                  isExternalArenaBlock &&
                                  conn.ownerUsername === block.authorUsername
                                ) && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDisconnectBacklink(conn.channelId)
                                    }
                                    title="Disconnect"
                                    aria-label={`Disconnect from ${conn.title}`}
                                    className="shrink-0 cursor-pointer p-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-[520px]:opacity-70 hover:opacity-100"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </li>
                            ))}

                            {dedupedRemoteChannels.map((remote) => {
                              const href = remote.ownerUsername
                                ? `/${encodeURIComponent(remote.ownerUsername)}/${encodeURIComponent(remote.slug)}`
                                : `/search?q=${encodeURIComponent(remote.slug)}`;
                              return (
                                <li
                                  key={`remote-${remote.id}`}
                                  className={cn(
                                    "group flex h-[46px] min-w-0 items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border px-3 text-[13px] transition-opacity max-[520px]:h-[50px]",
                                    remote.visibility === "open" && "arena-channel-open",
                                    remote.visibility === "private"
                                      ? "arena-channel-private"
                                      : remote.visibility !== "open" && "arena-channel-closed"
                                  )}
                                >
                                  <Link
                                    href={href}
                                    onClick={() => onNavigate?.()}
                                    className="flex min-w-0 flex-1 items-center justify-between gap-3 hover:underline"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <span className="truncate font-medium">
                                        {remote.title}
                                      </span>
                                      {typeof remote.blockCount === "number" && (
                                        <span className="arena-mono-axis shrink-0 text-xs opacity-70">
                                          {remote.blockCount}
                                        </span>
                                      )}
                                    </span>
                                    {remote.ownerUsername && (
                                      <span className="max-w-[40%] shrink-0 truncate text-xs opacity-90">
                                        {remote.ownerUsername}
                                      </span>
                                    )}
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {block.comments.length > 0 ? (
                          <ul className="space-y-3">
                            {block.comments.map((comment) => (
                              <li
                                key={comment.id}
                                className="group space-y-1 border-b border-arena-border/60 pb-2.5 last:border-b-0 last:pb-0"
                              >
                                <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-arena-fg-muted">
                                  <span className="min-w-0 truncate">
                                    {comment.authorFullName || comment.authorUsername} ·{" "}
                                    {formatCompactDate(comment.createdAt)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteComment(comment.id)}
                                    aria-label="Delete comment"
                                    className="shrink-0 cursor-pointer p-1.5 opacity-0 transition-opacity max-[520px]:opacity-70 group-hover:opacity-100 focus-visible:opacity-100 hover:text-arena-private-fg"
                                  >
                                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                </div>
                                <MarkdownProse content={comment.bodyMd} compact />
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-xs text-arena-fg-muted">
                            No comments yet.
                          </p>
                        )}

                        <BlockLightboxCommentComposer
                          blockId={block.id}
                          authenticated={authenticated}
                          promptSignIn={promptSignIn}
                          onCommentPosted={handleCommentPosted}
                          onError={setError}
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Live Are.na Connections & Mobile Safe-Area Spacing for Ephemeral Discovery Items */}
            {isEphemeralDiscovery && (
              <div className="mt-2 w-full max-w-full min-w-0 box-border border-t border-arena-border px-4 pt-4 pb-[max(3.5rem,env(safe-area-inset-bottom))] min-[521px]:px-5 min-[521px]:pb-5">
                <div className="mb-3 flex items-baseline justify-between gap-2 text-[13px]">
                  <h3 className="font-semibold text-arena-fg">Connections</h3>
                  {discRemoteChannels.length > 0 && (
                    <span className="arena-mono-axis rounded-[2px] bg-arena-surface px-1.5 py-0.5 text-[11px] font-medium text-arena-fg-secondary">
                      {discRemoteChannels.length}
                    </span>
                  )}
                </div>
                {discRemoteConnLoading ? (
                  <p className="text-xs text-arena-fg-muted">
                    Loading connections…
                  </p>
                ) : discRemoteChannels.length === 0 ? (
                  <p className="text-xs text-arena-fg-muted">
                    No public connections listed.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {discRemoteChannels.map((remote) => {
                      const href = remote.ownerUsername
                        ? `/${encodeURIComponent(remote.ownerUsername)}/${encodeURIComponent(remote.slug)}`
                        : `/search?q=${encodeURIComponent(remote.slug)}`;
                      return (
                        <li
                          key={`disc-remote-${remote.id}`}
                          className={cn(
                            "group flex h-[46px] min-w-0 items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border px-3 text-[13px] transition-opacity max-[520px]:h-[50px]",
                            remote.visibility === "open" && "arena-channel-open",
                            remote.visibility === "private"
                              ? "arena-channel-private"
                              : remote.visibility !== "open" && "arena-channel-closed"
                          )}
                        >
                          <Link
                            href={href}
                            onClick={() => onNavigate?.()}
                            className="flex min-w-0 flex-1 items-center justify-between gap-3 hover:underline"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="truncate font-medium">
                                {remote.title}
                              </span>
                              {typeof remote.blockCount === "number" && (
                                <span className="arena-mono-axis shrink-0 text-xs opacity-70">
                                  {remote.blockCount}
                                </span>
                              )}
                            </span>
                            {remote.ownerUsername && (
                              <span className="max-w-[40%] shrink-0 truncate text-xs opacity-90">
                                {remote.ownerUsername}
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );

  const blockEditModal =
    canOpenEditModal && block && editModalOpen ? (
      <BlockLightboxEditModal
        block={block}
        displayTitle={displayTitle}
        displayType={displayType}
        canEditBlock={canEditBlock}
        canShieldBlock={canShieldBlock}
        canPushBlock={canPushBlock}
        canDeleteBlock={canDeleteBlock}
        authenticated={authenticated}
        promptSignIn={promptSignIn}
        pushJob={pushJob}
        onPushJobCreated={setPushJob}
        onClose={() => setEditModalOpen(false)}
        onMetaSaved={handleMetaSaved}
        onShieldUpdated={handleShieldUpdated}
        onRestored={() => {
          loadBlock();
          onBlockChanged?.();
        }}
        onDeleted={handleBlockDeletedFromModal}
      />
    ) : null;

  if (mode === "page") {
    return (
      <>
        {innerLayout}
        {blockEditModal}
      </>
    );
  }

  const activeSlideKey = blockId ?? discoveryItem?.id ?? "block";

  return (
    <>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Block inspector"
        variants={backdropVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            onClose?.();
          }
        }}
        className="arena-scrim fixed inset-0 z-[70] h-full w-full max-w-full overflow-hidden p-0 min-[521px]:p-4 sm:p-5 lg:p-6"
      >
        <motion.div
          ref={lightboxRef}
          variants={glassModalVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="h-full w-full max-w-full min-w-0 overflow-hidden border border-arena-border bg-arena-bg min-[521px]:rounded-2xl"
        >
          <div className="relative h-full w-full">
            <AnimatePresence initial={false}>
              <motion.div
                key={activeSlideKey}
                variants={lightboxCrossfadeVariants}
                initial="enter"
                animate="center"
                exit="exit"
                className="absolute inset-0 h-full w-full"
              >
                {innerLayout}
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.div>
      </motion.div>
      {blockEditModal}
    </>
  );
}

/**
 * Isolated comment composer so typing in the textarea never re-renders the
 * BlockLightbox media stage or metadata inspector.
 */
const BlockLightboxCommentComposer = React.memo(
  function BlockLightboxCommentComposer({
    blockId,
    authenticated,
    promptSignIn,
    onCommentPosted,
    onError,
  }: {
    blockId: string;
    authenticated: boolean;
    promptSignIn: (reason?: string) => void;
    onCommentPosted: () => Promise<void>;
    onError: (message: string) => void;
  }) {
    const [commentBody, setCommentBody] = useState("");
    const [postingComment, setPostingComment] = useState(false);

    const handlePostComment = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!commentBody.trim()) return;
      if (!authenticated) {
        promptSignIn("post a comment");
        return;
      }
      setPostingComment(true);
      try {
        const res = await fetch("/api/comments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            blockId,
            bodyMd: commentBody.trim(),
          }),
        });
        if (res.status === 401) {
          promptSignIn("post a comment");
          return;
        }
        if (res.ok) {
          setCommentBody("");
          await onCommentPosted();
        }
      } catch {
        onError("Network error while posting comment.");
      } finally {
        setPostingComment(false);
      }
    };

    return (
      <form onSubmit={handlePostComment} className="space-y-2">
        <textarea
          rows={2}
          value={commentBody}
          onChange={(e) => setCommentBody(e.target.value)}
          placeholder="Add a comment..."
          aria-label="Add comment"
          className="w-full min-w-0 box-border resize-none rounded-[var(--arena-radius-1)] border border-transparent bg-arena-surface px-3 py-2 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
        />
        {commentBody.trim().length > 0 && (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={postingComment}
              className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
            >
              {postingComment ? "Posting..." : "Post"}
            </button>
          </div>
        )}
      </form>
    );
  }
);

/**
 * Isolated edit/sync/delete modal mounted ONLY while `editModalOpen === true`
 * so form keystrokes never re-render the main BlockLightbox media stage.
 */
function BlockLightboxEditModal({
  block,
  displayTitle,
  displayType,
  canEditBlock,
  canShieldBlock,
  canPushBlock,
  canDeleteBlock,
  authenticated,
  promptSignIn,
  pushJob,
  onPushJobCreated,
  onClose,
  onMetaSaved,
  onShieldUpdated,
  onRestored,
  onDeleted,
}: {
  block: BlockDetail;
  displayTitle: string | null;
  displayType: string;
  canEditBlock: boolean;
  canShieldBlock: boolean;
  canPushBlock: boolean;
  canDeleteBlock: boolean;
  authenticated: boolean;
  promptSignIn: (reason?: string) => void;
  pushJob: BridgeJobStatus | null;
  onPushJobCreated: (job: BridgeJobStatus) => void;
  onClose: () => void;
  onMetaSaved: (updated: BlockDetail) => void;
  onShieldUpdated: (updated: BlockDetail) => void;
  onRestored: () => void;
  onDeleted: (deletedId: string) => void;
}) {
  const [title, setTitle] = useState(block.title ?? "");
  const [descriptionMd, setDescriptionMd] = useState(block.descriptionMd ?? "");
  const [contentMd, setContentMd] = useState(block.contentMd ?? "");
  const [altText, setAltText] = useState(block.altText ?? "");
  const [sourceUrl, setSourceUrl] = useState(block.sourceUrl ?? "");
  const [savingMeta, setSavingMeta] = useState(false);
  const [deletingBlock, setDeletingBlock] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [pushTargetChannel, setPushTargetChannel] = useState("");
  const [pushSubmitting, setPushSubmitting] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [shieldBusy, setShieldBusy] = useState(false);
  const editTitleInputRef = useRef<HTMLInputElement>(null);

  const handleSaveMeta = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!authenticated) {
      promptSignIn("edit block metadata");
      return;
    }
    setSavingMeta(true);
    setModalError(null);

    try {
      const bodyPayload: Record<string, string | null> = {
        title: title.trim() || null,
        descriptionMd: descriptionMd.trim() || null,
        altText: altText.trim() || null,
        sourceUrl: sourceUrl.trim() || null,
      };
      if (block.type === "Text") {
        bodyPayload.contentMd = contentMd;
      }

      const res = await fetch(`/api/blocks/${encodeURIComponent(block.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      if (res.status === 401) {
        promptSignIn("edit block metadata");
        return;
      }
      const data = await safeReadJson<{
        block?: BlockDetail;
        arenaSync?: ArenaSyncFeedback;
        error?: string;
      }>(res);
      if (!res.ok || !data.block) {
        setModalError(data.error ?? "Failed to save changes.");
        return;
      }
      emitArenaSyncToast(data.arenaSync);
      onMetaSaved(data.block);
    } catch {
      setModalError("Network error while saving block.");
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteBlock = async () => {
    if (!authenticated) {
      promptSignIn("delete this block");
      return;
    }
    setDeletingBlock(true);
    setModalError(null);
    try {
      const res = await fetch(`/api/blocks/${encodeURIComponent(block.id)}`, {
        method: "DELETE",
      });
      if (res.status === 401) {
        promptSignIn("delete this block");
        return;
      }
      if (res.ok) {
        onDeleted(block.id);
      } else {
        const payload = await safeReadJson<{ error?: string }>(res);
        setModalError(payload.error ?? "Failed to delete block.");
      }
    } catch {
      setModalError("Network error while deleting block.");
    } finally {
      setDeletingBlock(false);
    }
  };

  const handlePushToArena = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushTargetChannel.trim()) return;
    if (!authenticated) {
      promptSignIn("push blocks to Are.na");
      return;
    }
    setPushSubmitting(true);
    setPushError(null);

    try {
      const res = await fetch("/api/bridge/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localBlockId: block.id,
          targetArenaChannel: pushTargetChannel.trim(),
        }),
      });
      if (res.status === 401) {
        promptSignIn("push blocks to Are.na");
        return;
      }
      const data = (await res.json()) as {
        job?: BridgeJobStatus;
        error?: string;
      };
      if (!res.ok || !data.job) {
        setPushError(data.error ?? "Unable to enqueue push to Are.na.");
        return;
      }
      onPushJobCreated(data.job);
      setPushTargetChannel("");
    } catch {
      setPushError("Network error while enqueuing push to Are.na.");
    } finally {
      setPushSubmitting(false);
    }
  };

  const handleToggleShield = async (nextShield: boolean) => {
    if (!authenticated) {
      promptSignIn("update auto-prune shield");
      return;
    }
    setShieldBusy(true);
    setModalError(null);
    try {
      const res = await fetch(`/api/blocks/${encodeURIComponent(block.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protectFromPrune: nextShield }),
      });
      if (res.status === 401) {
        promptSignIn("update auto-prune shield");
        return;
      }
      const data = (await res.json()) as { block?: BlockDetail; error?: string };
      if (!res.ok || !data.block) {
        setModalError(data.error ?? "Unable to update shield.");
        return;
      }
      onShieldUpdated(data.block);
    } catch {
      setModalError("Network error while updating shield.");
    } finally {
      setShieldBusy(false);
    }
  };

  const handleRestoreArchived = async (connectionId: string) => {
    if (!authenticated) {
      promptSignIn("restore archived blocks to Are.na");
      return;
    }
    setRestoreBusy(true);
    setRestoreError(null);
    setRestoreMessage(null);
    try {
      const res = await fetch(
        `/api/sync/restore/${encodeURIComponent(connectionId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = (await res.json()) as { notice?: string; error?: string };
      if (!res.ok) {
        setRestoreError(data.error ?? "Unable to restore block.");
        return;
      }
      setRestoreMessage(data.notice ?? "Restored to Are.na.");
      onRestored();
    } catch {
      setRestoreError("Network error while restoring block.");
    } finally {
      setRestoreBusy(false);
    }
  };

  const editModalSections: EditToggleModalSection[] = [];
  if (canEditBlock) {
    editModalSections.push({
      id: "details",
      label: "Details",
      content: (
        <div className="space-y-3">
          <div className="space-y-1">
            <label
              htmlFor="lightbox-title"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Title
            </label>
            <input
              ref={editTitleInputRef}
              id="lightbox-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full min-h-[38px] max-[520px]:min-h-[44px] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="lightbox-desc"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Description
            </label>
            <textarea
              id="lightbox-desc"
              rows={3}
              value={descriptionMd}
              onChange={(e) => setDescriptionMd(e.target.value)}
              className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>

          {block.type === "Text" && (
            <div className="space-y-1">
              <label
                htmlFor="lightbox-content"
                className="block text-xs font-medium text-arena-fg-secondary"
              >
                Body (Markdown)
              </label>
              <textarea
                id="lightbox-content"
                rows={5}
                value={contentMd}
                onChange={(e) => setContentMd(e.target.value)}
                className="arena-mono-axis w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
              />
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="lightbox-alt"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Alt text
            </label>
            <input
              id="lightbox-alt"
              type="text"
              value={altText}
              onChange={(e) => setAltText(e.target.value)}
              className="w-full min-h-[38px] max-[520px]:min-h-[44px] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="lightbox-source-url"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Source URL
            </label>
            <input
              id="lightbox-source-url"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://..."
              className="w-full min-h-[38px] max-[520px]:min-h-[44px] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>
        </div>
      ),
    });
  }

  if (
    canShieldBlock ||
    canPushBlock ||
    (block.syncState === "archived_local_only" && canEditBlock)
  ) {
    editModalSections.push({
      id: "sync-archive",
      label: "Sync & Archive",
      content: (
        <div className="space-y-3">
          {canShieldBlock && (
            <label className="flex cursor-pointer items-start justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2.5">
              <div className="min-w-0">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-arena-fg">
                  <Shield className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                  <span>Shield from Auto-Prune</span>
                </span>
                <span className="mt-0.5 block text-[11px] text-arena-fg-muted">
                  Keep this block online on Are.na when automatic pruning runs.
                </span>
              </div>
              <input
                type="checkbox"
                checked={Boolean(block.protectFromPrune)}
                disabled={shieldBusy}
                onChange={(e) => void handleToggleShield(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--arena-fg)]"
              />
            </label>
          )}

          {block.syncState === "archived_local_only" &&
            canEditBlock &&
            block.connections[0] && (
              <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-3 space-y-2">
                <p className="text-xs text-arena-fg-secondary">
                  This block is archived locally after online pruning.
                </p>
                <button
                  type="button"
                  disabled={restoreBusy}
                  onClick={() =>
                    void handleRestoreArchived(block.connections[0].connectionId)
                  }
                  className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong disabled:opacity-50"
                >
                  <RotateCcw
                    className={cn(
                      "h-3.5 w-3.5",
                      restoreBusy && "animate-spin motion-reduce:animate-none"
                    )}
                    aria-hidden="true"
                  />
                  <span>
                    {restoreBusy ? "Restoring…" : "Restore to Are.na"}
                  </span>
                </button>
                {restoreMessage && (
                  <p className="text-xs text-arena-open-fg">{restoreMessage}</p>
                )}
                {restoreError && (
                  <p className="text-xs text-arena-private-fg">{restoreError}</p>
                )}
              </div>
            )}

          {canPushBlock && (
            <form
              onSubmit={handlePushToArena}
              className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-3 space-y-2"
            >
              <label
                htmlFor="lightbox-push-target"
                className="flex items-center gap-1.5 text-xs font-medium text-arena-fg"
              >
                <Upload className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                <span>Push to Are.na</span>
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="lightbox-push-target"
                  type="text"
                  value={pushTargetChannel}
                  onChange={(e) => setPushTargetChannel(e.target.value)}
                  placeholder="Are.na channel URL, slug, or ID…"
                  className="min-w-0 flex-1 min-h-[36px] max-[520px]:min-h-[44px] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface/40 px-2.5 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={pushSubmitting || !pushTargetChannel.trim()}
                  className="inline-flex min-h-[36px] max-[520px]:min-h-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
                >
                  {pushSubmitting ? "Queuing…" : "Push"}
                </button>
              </div>
              {pushError && (
                <p className="text-xs text-arena-private-fg">{pushError}</p>
              )}
              {pushJob && (
                <p className="text-xs text-arena-fg-muted">
                  Push job #{pushJob.jobId}: {pushJob.state}
                </p>
              )}
            </form>
          )}
        </div>
      ),
    });
  }

  return (
    <EditToggleModal
      open
      onClose={onClose}
      title="Edit Block"
      subtitle={displayTitle || `Untitled ${displayType}`}
      icon={<Pencil className="h-3.5 w-3.5" />}
      layer="nested"
      size="md"
      error={modalError}
      initialFocusRef={canEditBlock ? editTitleInputRef : undefined}
      sections={editModalSections}
      dangerZone={
        canDeleteBlock
          ? {
              title: "Delete block",
              description:
                "Permanently deletes this block and disconnects it from all channels in loc.al.",
              actionLabel: "Delete block",
              confirmLabel: "Confirm delete",
              busyLabel: "Deleting…",
              busy: deletingBlock,
              onConfirm: handleDeleteBlock,
            }
          : undefined
      }
      footer={
        canEditBlock ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={savingMeta}
              onClick={() => void handleSaveMeta()}
              className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {savingMeta ? "Saving…" : "Save changes"}
            </button>
          </div>
        ) : undefined
      }
    />
  );
}
