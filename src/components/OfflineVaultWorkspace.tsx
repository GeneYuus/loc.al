"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ArrowRight,
  ExternalLink,
  FileText,
  HardDrive,
  Link2,
  PanelTop,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { EditToggleModal } from "@/components/EditToggleModal";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { useVaultOverlay } from "@/components/VaultOverlayProvider";
import { toMediaUrl } from "@/lib/media-url";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  RouteFetchError,
} from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArchivedConnectionItem,
  BlockSummary,
  ChannelSummary,
  SyncStatusResponse,
} from "@/lib/types";
import {
  normalizeOfflineView,
  type OfflineViewTab,
} from "@/lib/vault-navigation";
import { cn } from "@/lib/utils";
import { subscribeVaultMutation } from "@/lib/vault-events";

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

const VISIBILITY_SURFACE: Record<ChannelVisibility, string> = {
  open: "arena-channel-open border-arena-open-border",
  closed: "arena-channel-closed border-arena-closed-border",
  private: "arena-channel-private border-arena-private-border",
};

function formatDateCompact(iso: string | null | undefined): string {
  if (!iso) return "Archived locally";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Archived locally";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatSyncModeLabel(mode: ChannelSummary["bridgeSyncMode"]): string {
  if (mode === "bidirectional") return "2-way sync";
  if (mode === "pull_mirror") return "Mirrored";
  return "Local";
}

const OFFLINE_CHANNEL_BATCH_SIZE = 24;
const OFFLINE_BLOCK_BATCH_SIZE = 36;
const OFFLINE_PRUNED_BATCH_SIZE = 36;

export function OfflineVaultWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const {
    openSplash,
    showLandingSplash,
    savingSplashPref,
    setShowLandingSplash,
  } = useVaultOverlay();
  const [manageOpen, setManageOpen] = useState(false);

  const activeTab: OfflineViewTab = normalizeOfflineView(
    searchParams.get("view")
  );

  const CHANNELS_KEY = "/api/channels?includePreviews=true";
  const BLOCKS_KEY = "/api/blocks?limit=100";
  const SYNC_STATUS_KEY = "/api/sync/status";

  interface ChannelsPayload {
    channels?: ChannelSummary[];
  }
  interface BlocksPayload {
    blocks?: BlockSummary[];
    total?: number;
  }

  const cachedChannels = getCachedRoute<ChannelsPayload>(CHANNELS_KEY, {
    touch: false,
  })?.data;
  const cachedBlocks = getCachedRoute<BlocksPayload>(BLOCKS_KEY, {
    touch: false,
  })?.data;
  const cachedStatus =
    getCachedRoute<SyncStatusResponse | null>(SYNC_STATUS_KEY, {
      touch: false,
    })?.data ?? null;
  const hasWarmCache = Boolean(cachedChannels && cachedBlocks);

  const [channels, setChannels] = useState<ChannelSummary[]>(
    Array.isArray(cachedChannels?.channels) ? cachedChannels.channels : []
  );
  const [blocks, setBlocks] = useState<BlockSummary[]>(
    Array.isArray(cachedBlocks?.blocks) ? cachedBlocks.blocks : []
  );
  const [totalBlocks, setTotalBlocks] = useState(
    typeof cachedBlocks?.total === "number"
      ? cachedBlocks.total
      : Array.isArray(cachedBlocks?.blocks)
        ? cachedBlocks.blocks.length
        : 0
  );
  const [prunedFiles, setPrunedFiles] = useState<ArchivedConnectionItem[]>(
    Array.isArray(cachedStatus?.archivedConnections)
      ? cachedStatus.archivedConnections
      : []
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatusResponse | null>(
    cachedStatus
  );
  const [loading, setLoading] = useState(!hasWarmCache);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [localQuery, setLocalQuery] = useState("");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const loadOfflineVault = useCallback(async (force = false) => {
    const reqSeq = ++requestSeqRef.current;
    if (force) {
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/blocks");
      invalidateRouteCache("/api/sync");
    }
    const warmChannels = !force
      ? getCachedRoute<ChannelsPayload>(CHANNELS_KEY, { touch: true })
      : null;
    const warmBlocks = !force
      ? getCachedRoute<BlocksPayload>(BLOCKS_KEY, { touch: true })
      : null;
    if (!warmChannels || !warmBlocks) {
      setLoading(true);
    }
    setErrorMessage(null);
    try {
      const applyChannels = (chData: ChannelsPayload) => {
        if (requestSeqRef.current !== reqSeq) return;
        setChannels(Array.isArray(chData.channels) ? chData.channels : []);
      };
      const applyBlocks = (blkData: BlocksPayload) => {
        if (requestSeqRef.current !== reqSeq) return;
        const loadedBlocks = Array.isArray(blkData.blocks) ? blkData.blocks : [];
        setBlocks(loadedBlocks);
        setTotalBlocks(
          typeof blkData.total === "number" ? blkData.total : loadedBlocks.length
        );
      };
      const applyStatus = (stData: SyncStatusResponse | null) => {
        if (requestSeqRef.current !== reqSeq) return;
        setSyncStatus(stData);
        setPrunedFiles(
          Array.isArray(stData?.archivedConnections)
            ? stData.archivedConnections
            : []
        );
      };

      // Strictly local API calls — zero outbound Are.na API requests
      const [chData, blkData, stData] = await Promise.all([
        fetchRouteSWR<ChannelsPayload>(
          CHANNELS_KEY,
          () => fetchJsonRoute<ChannelsPayload>(CHANNELS_KEY),
          { force, onUpdate: applyChannels }
        ),
        fetchRouteSWR<BlocksPayload>(
          BLOCKS_KEY,
          () => fetchJsonRoute<BlocksPayload>(BLOCKS_KEY),
          { force, onUpdate: applyBlocks }
        ),
        fetchRouteSWR<SyncStatusResponse>(
          SYNC_STATUS_KEY,
          () => fetchJsonRoute<SyncStatusResponse>(SYNC_STATUS_KEY),
          { force, onUpdate: applyStatus }
        ).catch((err: unknown) => {
          if (err instanceof RouteFetchError && err.status === 401) {
            return null;
          }
          return null;
        }),
      ]);

      applyChannels(chData);
      applyBlocks(blkData);
      applyStatus(stData);
    } catch (err) {
      if (requestSeqRef.current !== reqSeq) return;
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load local vault."
      );
    } finally {
      if (requestSeqRef.current === reqSeq) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void loadOfflineVault(false);
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loadOfflineVault]);

  useEffect(() => {
    return subscribeVaultMutation(() => {
      void loadOfflineVault(true);
    });
  }, [loadOfflineVault]);

  const setTab = useCallback(
    (next: OfflineViewTab) => {
      const href = next === "all" ? "/offline" : `/offline?view=${next}`;
      router.push(href, { scroll: false });
    },
    [router]
  );

  const handleRestorePruned = useCallback(
    async (item: ArchivedConnectionItem) => {
      setRestoringId(item.connectionId);
      setRestoreNotice(null);
      try {
        const res = await fetch("/api/sync/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ connectionId: item.connectionId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "Could not restore block to Are.na.");
        }
        setRestoreNotice(
          data.message ||
            `Queued "${item.blockTitle || "block"}" to restore back to Are.na.`
        );
        await loadOfflineVault(true);
      } catch (err) {
        setRestoreNotice(
          err instanceof Error ? err.message : "Restore failed."
        );
      } finally {
        setRestoringId(null);
      }
    },
    [loadOfflineVault]
  );

  const handleBlockChanged = useCallback(() => {
    void loadOfflineVault(true);
  }, [loadOfflineVault]);

  const normalizedQuery = localQuery.trim().toLowerCase();

  const filteredChannels = useMemo(() => {
    if (!normalizedQuery) return channels;
    return channels.filter(
      (ch) =>
        ch.title.toLowerCase().includes(normalizedQuery) ||
        ch.slug.toLowerCase().includes(normalizedQuery) ||
        (ch.descriptionMd?.toLowerCase().includes(normalizedQuery) ?? false) ||
        ch.ownerUsername.toLowerCase().includes(normalizedQuery)
    );
  }, [channels, normalizedQuery]);

  const filteredBlocks = useMemo(() => {
    if (!normalizedQuery) return blocks;
    return blocks.filter(
      (b) =>
        (b.title?.toLowerCase().includes(normalizedQuery) ?? false) ||
        (b.contentMd?.toLowerCase().includes(normalizedQuery) ?? false) ||
        (b.descriptionMd?.toLowerCase().includes(normalizedQuery) ?? false) ||
        (b.sourceUrl?.toLowerCase().includes(normalizedQuery) ?? false) ||
        b.type.toLowerCase().includes(normalizedQuery)
    );
  }, [blocks, normalizedQuery]);

  const filteredPruned = useMemo(() => {
    if (!normalizedQuery) return prunedFiles;
    return prunedFiles.filter(
      (item) =>
        (item.blockTitle?.toLowerCase().includes(normalizedQuery) ?? false) ||
        item.channelTitle.toLowerCase().includes(normalizedQuery) ||
        item.ownerUsername.toLowerCase().includes(normalizedQuery) ||
        item.blockType.toLowerCase().includes(normalizedQuery)
    );
  }, [prunedFiles, normalizedQuery]);

  const filteredBlockIds = useMemo(
    () => filteredBlocks.map((b) => b.id),
    [filteredBlocks]
  );

  const prunedBlockIds = useMemo(
    () => filteredPruned.map((item) => item.blockId),
    [filteredPruned]
  );

  const batchResetKey = `${activeTab}|${normalizedQuery}`;
  const prunedBatch = useInfiniteScrollBatch(
    filteredPruned.length,
    OFFLINE_PRUNED_BATCH_SIZE,
    batchResetKey,
    activeTab === "all" || activeTab === "pruned"
  );
  const channelsBatch = useInfiniteScrollBatch(
    filteredChannels.length,
    OFFLINE_CHANNEL_BATCH_SIZE,
    batchResetKey,
    activeTab === "all" || activeTab === "channels"
  );
  const blocksBatch = useInfiniteScrollBatch(
    filteredBlocks.length,
    OFFLINE_BLOCK_BATCH_SIZE,
    batchResetKey,
    activeTab === "all" || activeTab === "blocks"
  );

  const visiblePruned = useMemo(
    () => filteredPruned.slice(0, prunedBatch.visibleCount),
    [filteredPruned, prunedBatch.visibleCount]
  );
  const visibleChannels = useMemo(
    () => filteredChannels.slice(0, channelsBatch.visibleCount),
    [filteredChannels, channelsBatch.visibleCount]
  );
  const visibleBlocks = useMemo(
    () => filteredBlocks.slice(0, blocksBatch.visibleCount),
    [filteredBlocks, blocksBatch.visibleCount]
  );

  const channelPrefetchMap = useMemo(() => {
    const map = new Map<
      string,
      ReturnType<typeof createRoutePrefetchHandlers>
    >();
    for (const ch of visibleChannels) {
      map.set(ch.id, createRoutePrefetchHandlers(channelRouteKey(ch.slug)));
    }
    return map;
  }, [visibleChannels]);

  const tabs: Array<{ id: OfflineViewTab; label: string; count: number }> = [
    {
      id: "all",
      label: "All",
      count: channels.length + totalBlocks,
    },
    { id: "channels", label: "Channels", count: channels.length },
    { id: "blocks", label: "Blocks", count: totalBlocks },
    { id: "pruned", label: "Pruned Files", count: prunedFiles.length },
  ];

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell min-[521px]:pb-24">
        {/* Clean Are.na Breadcrumb Header */}
        <section aria-label="Offline replication header" className="pb-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <nav
              aria-label="Offline breadcrumb"
              className="flex flex-wrap items-center gap-x-[0.535em] gap-y-1 text-[1.75rem] leading-[1.25] font-bold max-[520px]:text-[1.25rem]"
            >
              <Link
                href="/"
                className="text-arena-fg-subtle transition-colors hover:text-arena-fg"
              >
                loc.al
              </Link>
              <span
                aria-hidden="true"
                className="inline-block h-[1em] w-[2px] shrink-0 rotate-[22.5deg] bg-arena-border-strong"
              />
              <span className="text-arena-fg-secondary">Offline</span>
            </nav>

            <button
              type="button"
              onClick={() => setManageOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={manageOpen}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Manage</span>
            </button>
          </div>

          {/* Unboxed archival metadata strip */}
          <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-arena-fg-muted">
            <HardDrive className="h-3.5 w-3.5 text-arena-fg-secondary" aria-hidden="true" />
            <span className="arena-mono-axis">{channels.length} channels</span>
            <span aria-hidden="true">·</span>
            <span className="arena-mono-axis">{totalBlocks} blocks</span>
            <span aria-hidden="true">·</span>
            <span className="arena-mono-axis text-arena-open-fg">
              {prunedFiles.length} pruned
            </span>
          </p>

          {/* Are.na Underlined View Rail + Flat Borderless Local Search */}
          <div className="mt-7 flex flex-col gap-5 min-[521px]:flex-row min-[521px]:items-start min-[521px]:justify-between min-[521px]:gap-6">
            <ArenaFilterRail
              label="View"
              ariaLabel="Offline replication views"
              options={tabs}
              value={activeTab}
              onChange={setTab}
              className="min-[521px]:min-w-[200px]"
            />

            <div className="relative w-full min-[521px]:max-w-xs min-[521px]:border-b min-[521px]:border-arena-border min-[521px]:pb-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-0 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={localQuery}
                onChange={(e) => setLocalQuery(e.target.value)}
                placeholder="Filter local archive..."
                aria-label="Filter local channels, blocks, and pruned files"
                className="w-full border-0 bg-transparent py-1 pr-6 pl-6 text-xs text-arena-fg placeholder:text-arena-fg-muted focus:outline-none"
              />
              {localQuery && (
                <button
                  type="button"
                  onClick={() => setLocalQuery("")}
                  aria-label="Clear filter"
                  className="absolute top-1/2 right-0 -translate-y-1/2 cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </section>

        {restoreNotice && (
          <div className="mt-5 rounded-lg border border-arena-border bg-arena-surface px-4 py-2.5 text-xs text-arena-fg">
            {restoreNotice}
          </div>
        )}

        {errorMessage ? (
          <section className="mt-8 rounded-lg border border-arena-private-border bg-arena-private-bg p-5 text-xs text-arena-private-fg">
            <p className="font-medium">{errorMessage}</p>
            <button
              type="button"
              onClick={() => void loadOfflineVault(true)}
              className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-arena-private-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </section>
        ) : loading ? (
          <section className="py-16 text-center text-sm text-arena-fg-muted">
            Loading local vault...
          </section>
        ) : (
          <div className="mt-8 space-y-12">
            {/* PRUNED FILES SECTION (shown in Pruned Files tab, or at top of All when pruned files exist) */}
            {(activeTab === "pruned" ||
              (activeTab === "all" && filteredPruned.length > 0)) && (
              <section aria-label="Pruned Files">
                <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-base font-semibold text-arena-fg">
                      Pruned Files
                    </h2>
                    <span className="arena-mono-axis text-xs text-arena-open-fg">
                      {filteredPruned.length}
                    </span>
                  </div>
                </div>

                {filteredPruned.length === 0 ? (
                  <div className="rounded-xl border border-arena-border bg-arena-surface px-6 py-10 text-center">
                    <Archive
                      className="mx-auto h-5 w-5 text-arena-fg-subtle"
                      aria-hidden="true"
                    />
                    <p className="mt-2.5 text-sm font-medium text-arena-fg">
                      {normalizedQuery
                        ? "No matching pruned files."
                        : "No pruned files yet."}
                    </p>
                    <Link
                      href="/settings#auto-prune"
                      className="mt-3.5 inline-flex items-center gap-1.5 rounded-lg border border-arena-border bg-arena-bg px-3.5 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
                    >
                      <span>Auto-Prune settings</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                ) : (
                  <div className="divide-y divide-arena-border rounded-xl border border-arena-border bg-arena-bg">
                    {visiblePruned.map((item) => {
                      const thumbUrl = toMediaUrl(
                        item.thumbFilePath || item.localFilePath
                      );
                      const isRestoring = restoringId === item.connectionId;
                      return (
                        <div
                          key={item.connectionId}
                          className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-arena-surface/50"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-3.5">
                            <button
                              type="button"
                              onClick={() =>
                                openBlockModal(
                                  item.blockId,
                                  prunedBlockIds,
                                  handleBlockChanged
                                )
                              }
                              className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface text-[11px] text-arena-fg-muted"
                            >
                              {thumbUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={thumbUrl}
                                  alt={item.blockTitle || "Archived block"}
                                  loading="lazy"
                                  decoding="async"
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <span>{item.blockType.slice(0, 3)}</span>
                              )}
                            </button>

                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() =>
                                  openBlockModal(
                                    item.blockId,
                                    prunedBlockIds,
                                    handleBlockChanged
                                  )
                                }
                                className="block max-w-full cursor-pointer truncate text-left text-sm font-medium text-arena-fg hover:underline"
                              >
                                {item.blockTitle || `Untitled ${item.blockType}`}
                              </button>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-arena-fg-muted">
                                <Link
                                  href={`/${encodeURIComponent(item.ownerUsername)}/${encodeURIComponent(item.channelSlug)}`}
                                  className="hover:text-arena-fg hover:underline"
                                >
                                  {item.channelTitle}
                                </Link>
                                <span aria-hidden="true">·</span>
                                <span className="arena-mono-axis">
                                  Pruned {formatDateCompact(item.onlinePrunedAt)}
                                </span>
                                {item.localVerifiedSha256 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="inline-flex items-center gap-1 text-arena-open-fg">
                                      <ShieldCheck
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                      <span className="arena-mono-axis">
                                        {item.localVerifiedSha256.slice(0, 8)}
                                      </span>
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          {syncStatus?.writeEnabled && (
                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                disabled={isRestoring}
                                onClick={() => void handleRestorePruned(item)}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg disabled:opacity-50"
                              >
                                <RotateCcw
                                  className={cn(
                                    "h-3 w-3",
                                    isRestoring &&
                                      "animate-spin motion-reduce:animate-none"
                                  )}
                                  aria-hidden="true"
                                />
                                <span>
                                  {isRestoring ? "Restoring..." : "Restore"}
                                </span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {prunedBatch.hasMore && (
                  <InfiniteScrollSentinel onIntersect={prunedBatch.loadMore} />
                )}
              </section>
            )}

            {/* LOCALLY MIRRORED CHANNELS */}
            {(activeTab === "all" || activeTab === "channels") && (
              <section aria-label="Local Channels">
                <div className="mb-4 flex items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-base font-semibold text-arena-fg">
                      Local Channels
                    </h2>
                    <span className="arena-mono-axis text-xs text-arena-fg-muted">
                      {filteredChannels.length}
                    </span>
                  </div>
                </div>

                {filteredChannels.length === 0 ? (
                  <div className="rounded-xl border border-arena-border bg-arena-surface px-6 py-10 text-center text-xs text-arena-fg-muted">
                    {normalizedQuery
                      ? "No local channels match your filter."
                      : "No local channels mirrored yet."}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {visibleChannels.map((ch) => {
                      const previews = (ch.previewBlocks ?? []).slice(0, 4);
                      const prefetchHandlers = channelPrefetchMap.get(ch.id);
                      return (
                        <Link
                          key={ch.id}
                          href={`/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                          {...(prefetchHandlers ?? {})}
                          className={cn(
                            "group flex flex-col justify-between rounded-[var(--arena-radius-1)] border p-4 transition-colors hover:border-arena-border-strong",
                            VISIBILITY_SURFACE[ch.visibility]
                          )}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <h3
                                className={cn(
                                  "truncate text-sm font-semibold group-hover:underline",
                                  VISIBILITY_TEXT[ch.visibility]
                                )}
                              >
                                {ch.title}
                              </h3>
                              <span
                                className={cn(
                                  "shrink-0 pt-0.5",
                                  VISIBILITY_TEXT[ch.visibility]
                                )}
                              >
                                <ArenaIcon
                                  name={VISIBILITY_ICON[ch.visibility]}
                                  size={12}
                                />
                              </span>
                            </div>

                            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-arena-fg-muted">
                              <span>@{ch.ownerUsername}</span>
                              <span aria-hidden="true">·</span>
                              <span className="arena-mono-axis">
                                {ch.blockCount}{" "}
                                {ch.blockCount === 1 ? "block" : "blocks"}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{formatSyncModeLabel(ch.bridgeSyncMode)}</span>
                            </p>
                          </div>

                          {previews.length > 0 && (
                            <div className="mt-3.5 grid grid-cols-4 gap-2">
                              {previews.map((blk) => {
                                const thumb = toMediaUrl(
                                  blk.thumbFilePath || blk.localFilePath
                                );
                                return (
                                  <div
                                    key={blk.id}
                                    className={cn(
                                      "flex aspect-square items-center justify-center overflow-hidden text-[10px] text-arena-fg-muted",
                                      thumb
                                        ? "bg-transparent"
                                        : "rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg"
                                    )}
                                  >
                                    {thumb ? (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={thumb}
                                        alt=""
                                        loading="lazy"
                                        decoding="async"
                                        referrerPolicy="no-referrer"
                                        className="max-h-full max-w-full object-contain"
                                      />
                                    ) : (
                                      <span className="truncate px-1">
                                        {blk.type.slice(0, 3)}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                )}
                {channelsBatch.hasMore && (
                  <InfiniteScrollSentinel onIntersect={channelsBatch.loadMore} />
                )}
              </section>
            )}

            {/* LOCALLY REPLICATED BLOCKS */}
            {(activeTab === "all" || activeTab === "blocks") && (
              <section aria-label="Local Blocks">
                <div className="mb-4 flex items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-base font-semibold text-arena-fg">
                      Local Blocks
                    </h2>
                    <span className="arena-mono-axis text-xs text-arena-fg-muted">
                      {filteredBlocks.length}
                      {totalBlocks > blocks.length
                        ? ` of ${totalBlocks}`
                        : ""}
                    </span>
                  </div>
                </div>

                {filteredBlocks.length === 0 ? (
                  <div className="rounded-xl border border-arena-border bg-arena-surface px-6 py-10 text-center text-xs text-arena-fg-muted">
                    {normalizedQuery
                      ? "No local blocks match your filter."
                      : "No local blocks stored yet."}
                  </div>
                ) : (
                  <div className="arena-block-grid">
                    {visibleBlocks.map((block, idx) => {
                      const imgUrl = toMediaUrl(
                        block.thumbFilePath || block.localFilePath
                      );
                      const isPruned =
                        block.syncState === "archived_local_only" ||
                        Boolean(block.onlinePrunedAt);
                      const isPriority = idx < 4;
                      const isBordered =
                        block.type === "Channel" ||
                        block.type === "Text" ||
                        ((block.type === "Attachment" || block.type === "Link") &&
                          !imgUrl);
                      const attachmentChip =
                        (block.mimeType?.toLowerCase().includes("pdf")
                          ? "PDF"
                          : block.mimeType
                              ?.split("/")
                              .pop()
                              ?.replace(/^vnd\./i, "")
                              .slice(0, 6)
                              ?.toUpperCase()) || "FILE";
                      return (
                        <article
                          key={block.id}
                          className="group flex min-w-0 flex-col"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              openBlockModal(
                                block.id,
                                filteredBlockIds,
                                handleBlockChanged,
                                block
                              )
                            }
                            className={cn(
                              "arena-block-cell relative flex w-full cursor-pointer items-center justify-center overflow-hidden p-0 text-left",
                              isBordered
                                ? "arena-block-frame"
                                : "arena-block-stage"
                            )}
                          >
                            {imgUrl ? (
                              <div className="relative flex h-full w-full items-center justify-center bg-transparent">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={imgUrl}
                                  alt={block.title || `${block.type} block`}
                                  loading={isPriority ? "eager" : "lazy"}
                                  decoding="async"
                                  fetchPriority={isPriority ? "high" : undefined}
                                  referrerPolicy="no-referrer"
                                  className="max-h-full max-w-full object-contain"
                                />
                                {block.type === "Link" && (
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </span>
                                )}
                                {block.type === "Attachment" && (
                                  <span
                                    aria-hidden="true"
                                    className="arena-mono-axis pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center rounded-[2px] bg-black/75 px-1.5 text-[10px] font-medium tracking-wide text-white uppercase"
                                  >
                                    {attachmentChip}
                                  </span>
                                )}
                                {block.type === "Media" && (
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
                                  >
                                    <Play className="h-3 w-3 fill-current" />
                                  </span>
                                )}
                              </div>
                            ) : block.type === "Text" ? (
                              <div className="h-full w-full overflow-hidden bg-arena-bg p-4 text-xs leading-relaxed text-arena-fg-secondary">
                                <p className="line-clamp-8 whitespace-pre-wrap">
                                  {block.contentMd || block.title || "Text block"}
                                </p>
                              </div>
                            ) : (
                              <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-arena-fg-muted">
                                {block.type === "Link" ? (
                                  <Link2 className="h-5 w-5" aria-hidden="true" />
                                ) : (
                                  <FileText
                                    className="h-5 w-5"
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="line-clamp-2 max-w-full font-medium text-arena-fg">
                                  {block.title || block.type}
                                </span>
                              </div>
                            )}
                          </button>

                          <div className="mt-[10px] px-1 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                openBlockModal(
                                  block.id,
                                  filteredBlockIds,
                                  handleBlockChanged,
                                  block
                                )
                              }
                              className="block w-full cursor-pointer truncate text-center text-xs text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                            >
                              {block.title || `Untitled ${block.type}`}
                            </button>
                            {isPruned && (
                              <p className="mt-0.5 truncate text-center text-[11px] text-arena-fg-subtle">
                                Archived locally
                              </p>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
                {blocksBatch.hasMore && (
                  <InfiniteScrollSentinel onIntersect={blocksBatch.loadMore} />
                )}
              </section>
            )}
          </div>
        )}
      </main>

      <EditToggleModal
        open={manageOpen}
        onClose={() => setManageOpen(false)}
        title="Manage Offline Vault"
        subtitle="Local index, sync links & splash screen"
        icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
        layer="workspace"
        size="sm"
        sections={[
          {
            id: "local-index",
            label: "Local Index",
            content: (
              <div className="space-y-2.5">
                <p className="arena-mono-axis text-xs text-arena-fg-muted">
                  {channels.length} channels · {totalBlocks} blocks ·{" "}
                  {prunedFiles.length} pruned
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setManageOpen(false);
                    void loadOfflineVault(true);
                  }}
                  className="inline-flex min-h-[36px] max-[520px]:min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Refresh local index</span>
                </button>
              </div>
            ),
          },
          {
            id: "sync-links",
            label: "Sync & Auto-Prune",
            content: (
              <div className="space-y-2">
                <Link
                  href="/settings#autopilot"
                  onClick={() => setManageOpen(false)}
                  className="flex min-h-[38px] max-[520px]:min-h-[44px] items-center justify-between rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                >
                  <span>Sync Settings</span>
                  <ArrowRight className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                </Link>
                <Link
                  href="/settings#auto-prune"
                  onClick={() => setManageOpen(false)}
                  className="flex min-h-[38px] max-[520px]:min-h-[44px] items-center justify-between rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                >
                  <span>Auto-Prune Rules</span>
                  <ArrowRight className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                </Link>
              </div>
            ),
          },
          {
            id: "splash",
            label: "Splash Screen",
            content: (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => {
                    setManageOpen(false);
                    openSplash();
                  }}
                  className="inline-flex min-h-[36px] max-[520px]:min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                >
                  <PanelTop className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open Splash Screen</span>
                </button>

                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2.5">
                  <div>
                    <span className="block text-xs font-medium text-arena-fg">
                      Show on startup
                    </span>
                    <span className="mt-0.5 block text-[11px] text-arena-fg-muted">
                      Display the local vault splash screen when opening loc.al.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={showLandingSplash}
                    disabled={savingSplashPref}
                    onChange={(e) => void setShowLandingSplash(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[var(--arena-fg)]"
                  />
                </label>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
