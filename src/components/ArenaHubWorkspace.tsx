"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Globe,
  Play,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BlockHoverOverlay } from "@/components/BlockHoverOverlay";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { MarkdownProse } from "@/components/MarkdownProse";
import {
  MirrorChannelButton,
  refreshMirroredChannelFromArena,
} from "@/components/MirrorChannelButton";
import { MirroredStatusBadge } from "@/components/MirroredStatusBadge";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { resolveBlockPresentation } from "@/lib/block-media";
import { isSafeHttpUrl } from "@/lib/media-url";
import { buildUrlWithParams } from "@/lib/pagination";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockSummary,
  BridgeInspectResponse,
  BridgeJobStatus,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  BridgeSyncMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";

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

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatJobSummary(job: BridgeJobStatus): string {
  if (typeof job.progress === "object" && job.progress.message) {
    return job.progress.message;
  }
  if (job.failedReason) return job.failedReason;
  if (job.name === "bridge-block") {
    return `Mirror Are.na block #${String(job.data?.arenaBlockId ?? "")}`;
  }
  if (job.name === "sync-channel") {
    return `Mirror channel “${String(job.data?.channelInput ?? "")}”`;
  }
  if (job.name === "push-to-arena") {
    return `Push block to “${String(job.data?.targetArenaChannel ?? "")}”`;
  }
  return job.name;
}

function toRemotePreviewBlockSummary(
  block: BridgeRemoteBlockPreview
): BlockSummary {
  const authorHandle =
    (block.authorSlug || block.authorName || "arena")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "arena";
  const resolvedMime =
    block.attachmentContentType || block.imageContentType || null;
  const isGif = Boolean(
    resolvedMime?.toLowerCase().includes("image/gif") ||
      /\.gif(?:$|\?|#)/i.test(block.previewImageUrl ?? "")
  );
  const localFilePath =
    block.type === "Attachment"
      ? block.attachmentUrl || block.previewImageUrl || block.thumbnailUrl
      : block.previewImageUrl || block.thumbnailUrl;
  const thumbFilePath = isGif
    ? null
    : block.thumbnailUrl || block.previewImageUrl;

  return {
    id: `arena-${block.arenaBlockId}`,
    authorId: `arena-remote-${authorHandle}`,
    authorUsername: authorHandle,
    authorFullName: block.authorName || authorHandle,
    type: block.type,
    origin: "arena_bridged",
    title: block.title || block.attachmentFilename,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    sourceUrl: block.sourceUrl,
    embedHtml: block.embedHtml,
    altText: null,
    localFilePath,
    thumbFilePath,
    mimeType: resolvedMime,
    fileSizeBytes: block.attachmentFileSize,
    width: null,
    height: null,
    linkedChannelId: null,
    linkedChannel: null,
    arenaBlockId: block.arenaBlockId,
    arenaSourceUrl: block.arenaUrl,
    syncState: "synced",
    localVerifiedSha256: null,
    onlinePrunedAt: null,
    protectFromPrune: false,
    createdAt: block.updatedAt || new Date().toISOString(),
    updatedAt: block.updatedAt || new Date().toISOString(),
    connectionCount: 0,
    commentCount: 0,
    ownership: "external_arena",
    canEdit: false,
    canDelete: false,
    canShield: false,
    canPushToArena: false,
  };
}

interface RemoteBlockTileProps {
  block: BridgeRemoteBlockPreview;
  siblingIds: string[];
  onJobQueued: (job: BridgeJobStatus) => void;
}

function RemoteBlockTile({
  block,
  siblingIds,
  onJobQueued,
}: RemoteBlockTileProps) {
  const { openBlockModal } = useLightboxNav();
  const [connectOpen, setConnectOpen] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const connectTriggerRef = useRef<HTMLButtonElement | null>(null);

  const summary = toRemotePreviewBlockSummary(block);
  const presentation = resolveBlockPresentation(summary);
  const effectiveType = presentation.effectiveType;
  const previewImageUrl = presentation.previewImageUrl;
  const imgFailed = Boolean(previewImageUrl && failedUrl === previewImageUrl);
  const hasThumb = Boolean(previewImageUrl && !imgFailed);
  const safeSourceUrl = presentation.safeSourceUrl;
  const host = presentation.hostname;
  const displayTitle =
    block.title ||
    block.attachmentFilename ||
    host ||
    `Are.na ${effectiveType} #${block.arenaBlockId}`;
  const attachmentChip = presentation.attachmentChip;
  const authorLabel =
    block.authorName || (block.authorSlug ? `@${block.authorSlug}` : null);
  const relativeAddedLabel = block.updatedAt
    ? formatRelativeTime(block.updatedAt)
    : null;
  const useBorderedFrame =
    effectiveType === "Text" ||
    ((effectiveType === "Attachment" ||
      effectiveType === "Link" ||
      effectiveType === "Media") &&
      !hasThumb);

  const handleInspectClick = () => {
    if (connectOpen) return;
    openBlockModal(
      `arena-${block.arenaBlockId}`,
      siblingIds,
      undefined,
      summary
    );
  };

  return (
    <article
      className={cn(
        "group relative flex min-w-0 flex-col",
        connectOpen && "z-30"
      )}
    >
      <div
        className={cn(
          "arena-block-cell relative overflow-hidden text-left",
          useBorderedFrame ? "arena-block-frame" : "arena-block-stage"
        )}
      >
        <button
          type="button"
          onClick={handleInspectClick}
          aria-label={`Open ${displayTitle}`}
          className="block h-full w-full cursor-pointer text-left focus:outline-none"
        >
          {effectiveType === "Image" && (
            <div className="flex h-full w-full items-center justify-center bg-transparent">
              {hasThumb && previewImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewImageUrl}
                  alt={displayTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setFailedUrl(previewImageUrl)}
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-arena-fg-muted">
                  <ArenaIcon name="Asterisk" size={16} />
                  <span className="max-w-[160px] truncate">{displayTitle}</span>
                </div>
              )}
            </div>
          )}

          {effectiveType === "Text" && (
            <div className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-arena-bg p-5">
              <div className="overflow-hidden">
                <MarkdownProse
                  content={block.contentMd || block.descriptionMd || ""}
                  compact
                  className="line-clamp-[10]"
                />
              </div>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-arena-bg to-transparent"
              />
            </div>
          )}

          {effectiveType === "Link" &&
            (hasThumb && previewImageUrl ? (
              <div className="relative flex h-full w-full items-center justify-center bg-transparent">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewImageUrl}
                  alt={displayTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setFailedUrl(previewImageUrl)}
                  className="max-h-full max-w-full object-contain"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
                >
                  <ExternalLink className="h-3 w-3" />
                </span>
              </div>
            ) : (
              <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-5">
                <div className="flex items-center justify-between gap-2 text-arena-fg-muted">
                  <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <ExternalLink className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
                </div>
                <div className="space-y-1.5 overflow-hidden">
                  {displayTitle && displayTitle !== host && (
                    <p className="line-clamp-2 text-xs font-medium text-arena-fg">
                      {displayTitle}
                    </p>
                  )}
                  <p className="line-clamp-4 text-xs leading-relaxed text-arena-fg-secondary">
                    {presentation.webSnippet || safeSourceUrl}
                  </p>
                </div>
                <span className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                  {host || "Link"}
                </span>
              </div>
            ))}

          {effectiveType === "Attachment" &&
            (hasThumb && previewImageUrl ? (
              <div className="relative flex h-full w-full items-center justify-center bg-transparent">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewImageUrl}
                  alt={displayTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setFailedUrl(previewImageUrl)}
                  className="max-h-full max-w-full object-contain"
                />
                <span
                  aria-hidden="true"
                  className="arena-mono-axis pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center rounded-[2px] bg-black/75 px-1.5 text-[10px] font-medium tracking-wide text-white uppercase"
                >
                  {attachmentChip}
                </span>
              </div>
            ) : (
              <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-5">
                <div className="flex items-center justify-between text-xs text-arena-fg-muted">
                  <FileText className="h-4 w-4" aria-hidden="true" />
                  <span className="arena-mono-axis uppercase">
                    {attachmentChip}
                  </span>
                </div>
                <div className="space-y-1">
                  <p className="line-clamp-3 text-sm font-medium text-arena-fg">
                    {displayTitle}
                  </p>
                  {block.attachmentFileSize ? (
                    <p className="arena-mono-axis text-xs text-arena-fg-muted">
                      {formatFileSize(block.attachmentFileSize)}
                    </p>
                  ) : null}
                </div>
                <p className="arena-mono-axis truncate text-[11px] text-arena-fg-subtle">
                  {block.attachmentContentType || "Attachment"}
                </p>
              </div>
            ))}

          {effectiveType === "Media" && (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              {hasThumb && previewImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewImageUrl}
                  alt={displayTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setFailedUrl(previewImageUrl)}
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-5">
                  <Play className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
                  <div className="space-y-1 overflow-hidden">
                    <p className="line-clamp-3 text-xs font-medium text-arena-fg">
                      {displayTitle}
                    </p>
                    {presentation.webSnippet && (
                      <p className="line-clamp-2 text-[11px] leading-relaxed text-arena-fg-secondary">
                        {presentation.webSnippet}
                      </p>
                    )}
                  </div>
                  <span className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                    {host || "Media"}
                  </span>
                </div>
              )}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
              >
                <Play className="h-3 w-3 fill-current" />
              </span>
            </div>
          )}
        </button>

        {/* Minimal Are.na Hover Overlay */}
        <BlockHoverOverlay
          active={connectOpen}
          connectTriggerRef={connectTriggerRef}
          onConnectToggle={(e) => {
            e.stopPropagation();
            connectTriggerRef.current = e.currentTarget;
            setConnectOpen((prev) => !prev);
          }}
          authorLabel={authorLabel}
          timestampLabel={relativeAddedLabel}
          externalHref={block.arenaUrl}
          externalTitle="Open block on Are.na"
          externalAriaLabel={`Open Are.na block #${block.arenaBlockId}`}
        />
      </div>

      <BridgeConnectPopover
        arenaBlockId={block.arenaBlockId}
        blockTitle={displayTitle}
        open={connectOpen}
        triggerRef={connectTriggerRef}
        onClose={() => setConnectOpen(false)}
        onJobQueued={onJobQueued}
      />

      {/* Centered muted Are.na caption matching BlockCard */}
      <div className="mt-[10px] px-1 text-center">
        <button
          type="button"
          onClick={handleInspectClick}
          className="block w-full cursor-pointer truncate text-center text-xs text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        {block.localImport?.imported && (
          <p
            className="mt-0.5 inline-flex items-center justify-center gap-1 text-[11px] text-arena-fg-subtle"
            title="Already imported to loc.al"
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            <span>Imported</span>
          </p>
        )}
      </div>
    </article>
  );
}

const BRIDGE_PAGE_SIZE = 24;

function appendUniqueByKey<T>(
  prev: T[],
  incoming: T[],
  getKey: (item: T) => string | number
): T[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map(getKey));
  const additions: T[] = [];
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      additions.push(item);
    }
  }
  return additions.length > 0 ? [...prev, ...additions] : prev;
}

export function ArenaHubWorkspace() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const {
    loading: authLoading,
    authenticated,
    arenaConnection,
    promptSignIn,
  } = useAuth();

  const urlQuery = searchParams.get("q")?.trim() ?? "";

  // Preserve client-only hash redirect if someone opens /bridge#discovery-cache
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash === "#discovery-cache") {
      router.replace("/settings#discovery-cache", { scroll: false });
    }
  }, [router]);

  const [draftInputQuery, setDraftInputQuery] = useState<{
    baseUrlQuery: string;
    value: string;
  } | null>(null);
  const inputQuery =
    draftInputQuery && draftInputQuery.baseUrlQuery === urlQuery
      ? draftInputQuery.value
      : urlQuery;
  const setInputQuery = useCallback(
    (nextValue: string) => {
      setDraftInputQuery({ baseUrlQuery: urlQuery, value: nextValue });
    },
    [urlQuery]
  );

  const [inspectResult, setInspectResult] =
    useState<BridgeInspectResponse | null>(null);
  const [inspectLoadedKey, setInspectLoadedKey] = useState<string | null>(null);
  const [inspectLoadedPage, setInspectLoadedPage] = useState(1);
  const [inspectHasMoreRemote, setInspectHasMoreRemote] = useState(false);
  const [inspectLoadingMore, setInspectLoadingMore] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [refreshingInspect, setRefreshingInspect] = useState(false);
  const [writeEnabled, setWriteEnabled] = useState(
    Boolean(arenaConnection?.connected && arenaConnection.scope === "write")
  );
  const [mirrorSyncMode, setMirrorSyncMode] = useState<
    "pull_mirror" | "bidirectional"
  >("pull_mirror");
  const [syncingChannel, setSyncingChannel] = useState(false);
  const [mirroredChannelIds, setMirroredChannelIds] = useState<
    Record<number, BridgeSyncMode>
  >({});
  const [syncChannelError, setSyncChannelError] = useState<string | null>(null);

  // BullMQ jobs (rendered only when active or failed)
  const [jobs, setJobs] = useState<BridgeJobStatus[]>([]);
  const [jobsExpanded, setJobsExpanded] = useState(true);
  const [redisOfflineNotice, setRedisOfflineNotice] = useState<string | null>(
    null
  );

  // Optional Push Local Block drawer
  const [pushDrawerOpen, setPushDrawerOpen] = useState(false);
  const [localBlocks, setLocalBlocks] = useState<BlockSummary[]>([]);
  const [localBlocksError, setLocalBlocksError] = useState<string | null>(null);
  const [selectedLocalBlockId, setSelectedLocalBlockId] = useState("");
  const [pushTargetChannel, setPushTargetChannel] = useState("");
  const [pushingBlock, setPushingBlock] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  const inspectRequestKey = urlQuery;
  const inspectLoading =
    Boolean(urlQuery) && inspectLoadedKey !== inspectRequestKey;

  const activeInspectQueryRef = useRef(inspectRequestKey);
  const inspectLoadingMoreRef = useRef(false);
  const inspectMoreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeInspectQueryRef.current = inspectRequestKey;
  }, [inspectRequestKey]);

  const fetchJobs = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/bridge/sync?limit=12", {
        cache: "no-store",
        signal,
      });
      if (signal?.aborted) return;
      const data = await safeReadJson<{
        jobs?: BridgeJobStatus[];
        writeEnabled?: boolean;
        redisUnavailable?: boolean;
        error?: string;
      }>(res);
      if (signal?.aborted) return;
      if (typeof data?.writeEnabled === "boolean") {
        setWriteEnabled(data.writeEnabled);
      }
      if (res.status === 503 || data?.redisUnavailable) {
        setRedisOfflineNotice(
          data?.error ??
            "Background sync is paused. Live inspection is available while background mirroring is offline."
        );
        return;
      }
      if (res.ok) {
        setRedisOfflineNotice(null);
        setJobs(data?.jobs ?? []);
      }
    } catch {
      // Ignore abort / transient poll errors
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      void fetchJobs();
    });
    return () => {
      cancelled = true;
    };
  }, [authLoading, authenticated, fetchJobs]);

  const activeOrFailedJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          j.state === "waiting" ||
          j.state === "active" ||
          j.state === "delayed" ||
          j.state === "failed"
      ),
    [jobs]
  );

  const hasRunningJobs = jobs.some(
    (j) => j.state === "waiting" || j.state === "active" || j.state === "delayed"
  );

  useEffect(() => {
    if (!hasRunningJobs) return;
    let cancelled = false;
    let timerId: number | null = null;
    let activeController: AbortController | null = null;

    const scheduleNext = () => {
      if (cancelled || document.hidden) return;
      timerId = window.setTimeout(() => {
        timerId = null;
        void tick();
      }, 2000);
    };

    const tick = async () => {
      if (cancelled || document.hidden) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      await fetchJobs(controller.signal);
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
        void tick();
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
  }, [hasRunningJobs, fetchJobs]);

  // URL-synced Inspect (Page 1, followed by continuous infinite scroll)
  useEffect(() => {
    if (!urlQuery) {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    inspectMoreControllerRef.current?.abort();
    inspectMoreControllerRef.current = null;
    inspectLoadingMoreRef.current = false;

    const currentKey = urlQuery;

    fetch(
      `/api/bridge/inspect?q=${encodeURIComponent(urlQuery)}&page=1&per=${BRIDGE_PAGE_SIZE}`,
      { cache: "no-store", signal: controller.signal }
    )
      .then(async (res) => {
        const data = await safeReadJson<
          BridgeInspectResponse & { error?: string }
        >(res);
        if (cancelled) return;
        if (typeof data?.writeEnabled === "boolean") {
          setWriteEnabled(data.writeEnabled);
        }
        if (!res.ok || !data?.kind) {
          setInspectError(data?.error ?? "Unable to inspect Are.na target.");
          setInspectResult(null);
          setInspectHasMoreRemote(false);
          return;
        }
        setInspectError(null);
        setSyncChannelError(null);
        const result = data as BridgeInspectResponse;
        setInspectResult(result);
        setInspectLoadedPage(1);
        const pageCount = result.channels.length + result.blocks.length;
        setInspectHasMoreRemote(
          Boolean(result.meta?.hasMorePages) && pageCount > 0
        );
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setInspectError("Network error contacting /api/bridge/inspect.");
          setInspectResult(null);
          setInspectHasMoreRemote(false);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInspectLoadingMore(false);
          setInspectLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [urlQuery]);

  const submitInspectQuery = useCallback(
    (queryStr: string) => {
      const trimmed = queryStr.trim();
      if (!trimmed) return;
      const nextUrl = buildUrlWithParams(pathname, searchParams, {
        tab: null,
        q: trimmed,
        page: null,
      });
      router.push(nextUrl, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const handleInspectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitInspectQuery(inputQuery);
  };

  const handleRefreshInspectFromArena = async () => {
    if (!urlQuery || refreshingInspect) return;
    inspectMoreControllerRef.current?.abort();
    inspectMoreControllerRef.current = null;
    inspectLoadingMoreRef.current = false;
    setInspectLoadingMore(false);
    setRefreshingInspect(true);
    setInspectError(null);
    try {
      const res = await fetch(
        `/api/bridge/inspect?q=${encodeURIComponent(urlQuery)}&page=1&per=${BRIDGE_PAGE_SIZE}&refresh=1`,
        { cache: "no-store" }
      );
      const data = await safeReadJson<
        BridgeInspectResponse & { error?: string }
      >(res);
      if (typeof data?.writeEnabled === "boolean") {
        setWriteEnabled(data.writeEnabled);
      }
      if (!res.ok || !data?.kind) {
        setInspectError(data?.error ?? "Unable to refresh from Are.na.");
        return;
      }
      const result = data as BridgeInspectResponse;
      setInspectResult(result);
      setInspectLoadedPage(1);
      const pageCount = result.channels.length + result.blocks.length;
      setInspectHasMoreRemote(
        Boolean(result.meta?.hasMorePages) && pageCount > 0
      );
    } catch {
      setInspectError("Network error refreshing from Are.na.");
    } finally {
      setRefreshingInspect(false);
    }
  };

  const handleJobQueued = (job: BridgeJobStatus) => {
    setRedisOfflineNotice(null);
    setJobsExpanded(true);
    setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
  };

  const handleMirrorEntireChannel = async (
    channel: BridgeRemoteChannelPreview,
    alreadyMirrored = false
  ) => {
    if (!authenticated) {
      promptSignIn(
        alreadyMirrored
          ? "refresh a mirrored Are.na channel"
          : "mirror an Are.na channel into loc.al"
      );
      return;
    }
    setSyncingChannel(true);
    setSyncChannelError(null);
    try {
      if (alreadyMirrored) {
        const refreshed = await refreshMirroredChannelFromArena({
          localSlug: channel.localImport?.localChannelSlug,
          arenaSlug: channel.slug,
          ownerUsername: channel.ownerSlug,
          title: channel.title,
        });
        if (refreshed.status === 401) {
          promptSignIn("refresh a mirrored Are.na channel");
          return;
        }
        if (!refreshed.ok) {
          setSyncChannelError(
            refreshed.error ?? "Unable to refresh mirrored channel."
          );
          return;
        }
        return;
      }

      const res = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput: channel.slug,
          syncMode: mirrorSyncMode,
        }),
      });
      if (res.status === 401) {
        promptSignIn("mirror an Are.na channel into loc.al");
        return;
      }
      const data = await safeReadJson<{
        job?: BridgeJobStatus;
        redisUnavailable?: boolean;
        error?: string;
      }>(res);
      if (!res.ok || !data?.job) {
        setSyncChannelError(
          data?.error ?? "Unable to enqueue channel mirror job."
        );
        if (res.status === 503 || data?.redisUnavailable) {
          setRedisOfflineNotice(
            data?.error ??
              "Background sync is paused. Start the background sync service to mirror channels."
          );
        }
        return;
      }
      setMirroredChannelIds((prev) => ({
        ...prev,
        [channel.arenaChannelId]: mirrorSyncMode,
      }));
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/search");
      handleJobQueued(data.job);
    } catch {
      setSyncChannelError("Network error while mirroring channel.");
    } finally {
      setSyncingChannel(false);
    }
  };

  const handleOpenPushDrawer = async () => {
    if (!authenticated) {
      promptSignIn("push local blocks to Are.na");
      return;
    }
    const nextOpen = !pushDrawerOpen;
    setPushDrawerOpen(nextOpen);
    setPushError(null);
    if (!nextOpen) return;

    try {
      const res = await fetch("/api/blocks?limit=40", { cache: "no-store" });
      const data = await safeReadJson<{
        blocks?: BlockSummary[];
        error?: string;
      }>(res);
      if (!res.ok) {
        setLocalBlocksError(data?.error ?? "Unable to load local blocks.");
        setLocalBlocks([]);
        return;
      }
      setLocalBlocksError(null);
      const pushable = (data?.blocks ?? []).filter((b) => b.type !== "Channel");
      setLocalBlocks(pushable);
      if (pushable[0] && !selectedLocalBlockId) {
        setSelectedLocalBlockId(pushable[0].id);
      }
    } catch {
      setLocalBlocksError("Unable to reach loc.al blocks API.");
    }
  };

  const handlePushLocalBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLocalBlockId || !pushTargetChannel.trim()) return;
    if (!authenticated) {
      promptSignIn("push local blocks to Are.na");
      return;
    }
    setPushingBlock(true);
    setPushError(null);
    try {
      const res = await fetch("/api/bridge/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localBlockId: selectedLocalBlockId,
          targetArenaChannel: pushTargetChannel.trim(),
        }),
      });
      if (res.status === 401) {
        promptSignIn("push local blocks to Are.na");
        return;
      }
      const data = await safeReadJson<{
        job?: BridgeJobStatus;
        redisUnavailable?: boolean;
        error?: string;
      }>(res);
      if (!res.ok || !data?.job) {
        setPushError(data?.error ?? "Unable to enqueue push-to-arena job.");
        if (res.status === 503 || data?.redisUnavailable) {
          setRedisOfflineNotice(data?.error ?? "Background sync is paused.");
        }
        return;
      }
      handleJobQueued(data.job);
      setPushTargetChannel("");
    } catch {
      setPushError("Network error while queuing push job.");
    } finally {
      setPushingBlock(false);
    }
  };

  const effectiveConnected = Boolean(arenaConnection?.connected);

  const remoteBlockIds = useMemo(
    () => (inspectResult?.blocks ?? []).map((b) => `arena-${b.arenaBlockId}`),
    [inspectResult]
  );

  const totalLoadedInspectItems =
    (inspectResult?.channels.length ?? 0) + (inspectResult?.blocks.length ?? 0);
  const inspectBatch = useInfiniteScrollBatch(
    totalLoadedInspectItems,
    BRIDGE_PAGE_SIZE,
    inspectRequestKey,
    !inspectLoading && Boolean(inspectResult)
  );

  const loadNextInspectPage = useCallback(async () => {
    if (
      !urlQuery ||
      inspectLoading ||
      refreshingInspect ||
      inspectLoadingMoreRef.current ||
      !inspectHasMoreRemote
    ) {
      return;
    }
    const querySnapshot = urlQuery;
    const nextPage = inspectLoadedPage + 1;

    inspectMoreControllerRef.current?.abort();
    const controller = new AbortController();
    inspectMoreControllerRef.current = controller;
    inspectLoadingMoreRef.current = true;
    setInspectLoadingMore(true);

    try {
      const res = await fetch(
        `/api/bridge/inspect?q=${encodeURIComponent(urlQuery)}&page=${nextPage}&per=${BRIDGE_PAGE_SIZE}`,
        { cache: "no-store", signal: controller.signal }
      );
      const data = await safeReadJson<
        BridgeInspectResponse & { error?: string }
      >(res);
      if (
        controller.signal.aborted ||
        activeInspectQueryRef.current !== querySnapshot
      ) {
        return;
      }
      if (!res.ok || !data?.kind) {
        setInspectHasMoreRemote(false);
        return;
      }

      const incomingChannels = data.channels ?? [];
      const incomingBlocks = data.blocks ?? [];
      const incomingCount = incomingChannels.length + incomingBlocks.length;

      setInspectResult((prev) => {
        if (!prev) return data as BridgeInspectResponse;
        return {
          ...prev,
          meta: data.meta ?? prev.meta,
          channels: appendUniqueByKey(
            prev.channels,
            incomingChannels,
            (ch) => ch.arenaChannelId
          ),
          blocks: appendUniqueByKey(
            prev.blocks,
            incomingBlocks,
            (b) => b.arenaBlockId
          ),
        };
      });
      setInspectLoadedPage(nextPage);
      setInspectHasMoreRemote(
        Boolean(data.meta?.hasMorePages) && incomingCount > 0
      );
      if (incomingCount > 0) {
        inspectBatch.loadMore();
      }
    } catch {
      if (!controller.signal.aborted) {
        setInspectHasMoreRemote(false);
      }
    } finally {
      if (activeInspectQueryRef.current === querySnapshot) {
        inspectLoadingMoreRef.current = false;
        setInspectLoadingMore(false);
      }
    }
  }, [
    inspectBatch,
    inspectHasMoreRemote,
    inspectLoadedPage,
    inspectLoading,
    refreshingInspect,
    urlQuery,
  ]);

  const handleLoadMoreInspect = useCallback(() => {
    if (inspectBatch.hasMore) {
      inspectBatch.loadMore();
      return;
    }
    if (inspectHasMoreRemote && !inspectLoadingMoreRef.current) {
      void loadNextInspectPage();
    }
  }, [inspectBatch, inspectHasMoreRemote, loadNextInspectPage]);

  const visibleInspectChannels = inspectResult
    ? inspectResult.channels.slice(0, inspectBatch.visibleCount)
    : [];
  const visibleInspectBlocks = inspectResult
    ? inspectResult.blocks.slice(
        0,
        Math.max(0, inspectBatch.visibleCount - inspectResult.channels.length)
      )
    : [];

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        {/* Compact Seamless Browse & Mirror Header */}
        <header className="flex flex-col justify-between gap-4 pb-2 md:flex-row md:items-end">
          <div className="min-w-0 space-y-1.5">
            <h1 className="flex items-center gap-2 text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
              <Link
                href="/"
                className="text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                loc.al
              </Link>
              <span className="text-arena-fg-subtle" aria-hidden="true">
                /
              </span>
              <span>Are.na Browse &amp; Mirror</span>
            </h1>

            <p className="text-xs text-arena-fg-muted">
              <span
                className={cn(
                  "arena-mono-axis font-medium",
                  effectiveConnected ? "text-arena-fg" : "text-arena-fg-muted"
                )}
              >
                {effectiveConnected
                  ? `@${arenaConnection?.arenaUsername || "are.na"}`
                  : "Public read-only"}
              </span>
              <span aria-hidden="true" className="mx-2 text-arena-fg-subtle">
                ·
              </span>
              <span>
                Inspect remote Are.na channels, users, and blocks and mirror them locally.
              </span>
            </p>
          </div>

          <Link
            href="/settings#autopilot"
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-[var(--arena-radius-1)] border border-arena-border px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg md:self-auto"
          >
            <span>Sync Settings</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </header>

        {redisOfflineNotice && (
          <div className="mt-5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-2.5 text-xs text-arena-fg-secondary">
            {redisOfflineNotice}
          </div>
        )}

        {/* Browse & Mirror Workspace */}
        <div className="mt-6 space-y-8">
          <section className="space-y-4">
            <form
              onSubmit={handleInspectSubmit}
              className="flex flex-col gap-2 sm:flex-row"
            >
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-subtle"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={inputQuery}
                  onChange={(e) => setInputQuery(e.target.value)}
                  placeholder="Paste Are.na URL, channel slug, block ID, or @username…"
                  className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg py-2 pr-3 pl-9 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={inspectLoading || !inputQuery.trim()}
                  className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg disabled:opacity-50"
                >
                  <span>{inspectLoading ? "Inspecting…" : "Inspect"}</span>
                </button>
                {writeEnabled && (
                  <button
                    type="button"
                    onClick={() => void handleOpenPushDrawer()}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border px-3 py-2 text-xs text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Push local</span>
                  </button>
                )}
              </div>
            </form>

            {/* Optional Push Local Block Drawer */}
            {pushDrawerOpen && (
              <form
                onSubmit={handlePushLocalBlock}
                className="space-y-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-4 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-arena-fg">
                    Push local block to an Are.na channel
                  </span>
                  <button
                    type="button"
                    onClick={() => setPushDrawerOpen(false)}
                    className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                {localBlocksError && (
                  <p className="text-arena-private-fg">{localBlocksError}</p>
                )}
                <div className="grid gap-3 md:grid-cols-3">
                  <select
                    value={selectedLocalBlockId}
                    onChange={(e) => setSelectedLocalBlockId(e.target.value)}
                    className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg"
                  >
                    {localBlocks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.title || `${b.type} (${b.id.slice(0, 8)})`}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={pushTargetChannel}
                    onChange={(e) => setPushTargetChannel(e.target.value)}
                    placeholder="Target Are.na channel slug or URL"
                    className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg"
                  />
                  <button
                    type="submit"
                    disabled={
                      pushingBlock ||
                      !selectedLocalBlockId ||
                      !pushTargetChannel.trim()
                    }
                    className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
                  >
                    {pushingBlock ? "Queueing…" : "Queue Push"}
                  </button>
                </div>
                {pushError && (
                  <p role="alert" className="text-arena-private-fg">
                    {pushError}
                  </p>
                )}
              </form>
            )}

            {/* Collapsible Active / Failed Jobs Strip (hidden when idle) */}
            {activeOrFailedJobs.length > 0 && (
              <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface/60">
                <button
                  type="button"
                  onClick={() => setJobsExpanded((prev) => !prev)}
                  className="flex w-full cursor-pointer items-center justify-between px-4 py-2 text-xs text-arena-fg"
                >
                  <span className="font-medium">
                    Active Jobs ({activeOrFailedJobs.length})
                  </span>
                  {jobsExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5 text-arena-fg-muted" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-arena-fg-muted" />
                  )}
                </button>
                {jobsExpanded && (
                  <div className="divide-y divide-arena-border border-t border-arena-border">
                    {activeOrFailedJobs.map((job) => (
                      <div
                        key={job.jobId}
                        className="flex items-center justify-between gap-3 px-4 py-2 text-xs"
                      >
                        <span className="min-w-0 truncate text-arena-fg-secondary">
                          {formatJobSummary(job)}
                        </span>
                        <span
                          className={cn(
                            "arena-mono-axis shrink-0 capitalize",
                            job.state === "failed"
                              ? "text-arena-private-fg"
                              : "text-arena-fg-muted"
                          )}
                        >
                          {job.state}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {inspectError && (
              <p
                role="alert"
                className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg"
              >
                {inspectError}
              </p>
            )}
          </section>

          {/* Local-First Vault Cache Notice + Optional Refresh from Are.na */}
          {inspectResult?.servedFromLocalCache && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-arena-border pb-3 text-xs text-arena-fg-muted">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-arena-fg">Synced locally</span>
                <span aria-hidden="true" className="text-arena-fg-subtle">
                  ·
                </span>
                <span className="arena-mono-axis tabular-nums">
                  Last synced{" "}
                  {formatRelativeTime(inspectResult.localLastSyncedAt ?? null)}
                </span>
                <span aria-hidden="true" className="text-arena-fg-subtle">
                  ·
                </span>
                <span>Served from local vault</span>
              </div>
              <button
                type="button"
                disabled={refreshingInspect}
                onClick={() => void handleRefreshInspectFromArena()}
                className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg disabled:opacity-50"
              >
                <RefreshCw
                  className={cn(
                    "h-3 w-3",
                    refreshingInspect &&
                      "animate-spin motion-reduce:animate-none"
                  )}
                  aria-hidden="true"
                />
                <span>
                  {refreshingInspect
                    ? "Checking Are.na…"
                    : "Refresh from Are.na"}
                </span>
              </button>
            </div>
          )}

          {/* Remote User Profile Header (for @username inspection) */}
          {inspectResult?.kind === "user" && inspectResult.user && (
            <section className="flex flex-col justify-between gap-4 border-y border-arena-border py-5 md:flex-row md:items-center">
              <div className="flex min-w-0 items-start gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg">
                  {inspectResult.user.avatarUrl &&
                  isSafeHttpUrl(inspectResult.user.avatarUrl) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={inspectResult.user.avatarUrl}
                      alt={inspectResult.user.name}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span>
                      {inspectResult.user.initials ||
                        inspectResult.user.slug.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                    <span className="arena-mono-axis">
                      @{inspectResult.user.slug}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="arena-mono-axis tabular-nums">
                      {inspectResult.user.channelCount}{" "}
                      {inspectResult.user.channelCount === 1
                        ? "channel"
                        : "channels"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="arena-mono-axis tabular-nums">
                      {inspectResult.user.followerCount} followers
                    </span>
                  </div>
                  <h2 className="truncate text-base font-medium text-arena-fg">
                    {inspectResult.user.name || inspectResult.user.slug}
                  </h2>
                  {(inspectResult.user.bioPlain || inspectResult.user.bioMd) && (
                    <p className="max-w-2xl text-xs text-arena-fg-secondary">
                      {inspectResult.user.bioPlain || inspectResult.user.bioMd}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-arena-fg-muted">
                <Link
                  href={`/${encodeURIComponent(inspectResult.user.slug)}`}
                  className="font-medium text-arena-fg transition-colors hover:underline"
                >
                  Profile
                </Link>
                <span aria-hidden="true" className="text-arena-fg-subtle">
                  ·
                </span>
                <Link
                  href={`/${encodeURIComponent(inspectResult.user.slug)}/following`}
                  className="transition-colors hover:text-arena-fg hover:underline"
                >
                  Following
                </Link>
                {inspectResult.user.arenaUrl &&
                  isSafeHttpUrl(inspectResult.user.arenaUrl) && (
                    <>
                      <span aria-hidden="true" className="text-arena-fg-subtle">
                        ·
                      </span>
                      <a
                        href={inspectResult.user.arenaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 transition-colors hover:text-arena-fg hover:underline"
                      >
                        <span>Are.na</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </>
                  )}
              </div>
            </section>
          )}

          {/* Remote Channel Header */}
          {inspectResult?.channel && (
            <section className="flex flex-col justify-between gap-4 border-y border-arena-border py-5 md:flex-row md:items-center">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                  <span
                    className={VISIBILITY_TEXT[inspectResult.channel.visibility]}
                  >
                    <ArenaIcon
                      name={VISIBILITY_ICON[inspectResult.channel.visibility]}
                      size={11}
                    />
                  </span>
                  <span>
                    {inspectResult.channel.ownerName ||
                      inspectResult.channel.ownerSlug ||
                      "Are.na"}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="arena-mono-axis tabular-nums">
                    {inspectResult.channel.blockCount} blocks
                  </span>
                  {(inspectResult.channel.localImport?.imported ||
                    mirroredChannelIds[inspectResult.channel.arenaChannelId]) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <MirroredStatusBadge
                        mode={
                          inspectResult.channel.localImport?.bridgeSyncMode ??
                          mirroredChannelIds[
                            inspectResult.channel.arenaChannelId
                          ] ??
                          null
                        }
                        href={
                          inspectResult.channel.localImport?.imported
                            ? `/${encodeURIComponent(inspectResult.channel.localImport.localOwnerUsername)}/${encodeURIComponent(inspectResult.channel.localImport.localChannelSlug)}`
                            : undefined
                        }
                        countLabel={
                          inspectResult.channel.localImport &&
                          inspectResult.channel.localImport.importedBlockCount >
                            0
                            ? `(${inspectResult.channel.localImport.importedBlockCount}/${inspectResult.channel.blockCount})`
                            : null
                        }
                        className="font-sans"
                      />
                    </>
                  )}
                </div>
                <h2
                  className={cn(
                    "truncate text-base font-medium",
                    VISIBILITY_TEXT[inspectResult.channel.visibility]
                  )}
                >
                  {inspectResult.channel.title}
                </h2>
                {inspectResult.channel.descriptionMd && (
                  <p className="max-w-2xl text-xs text-arena-fg-secondary">
                    {inspectResult.channel.descriptionMd}
                  </p>
                )}
              </div>

              {(() => {
                const ch = inspectResult.channel!;
                const myArenaId = arenaConnection?.arenaUserId ?? null;
                const myArenaHandle =
                  arenaConnection?.arenaUsername?.trim().toLowerCase() ?? null;
                const isOwnInspectChannel =
                  (myArenaId !== null &&
                    ch.ownerArenaUserId !== null &&
                    ch.ownerArenaUserId !== undefined &&
                    ch.ownerArenaUserId === myArenaId) ||
                  (myArenaHandle !== null &&
                    Boolean(ch.ownerSlug) &&
                    ch.ownerSlug!.trim().toLowerCase() === myArenaHandle);

                const isMirrored = Boolean(
                  ch.localImport?.imported ||
                    mirroredChannelIds[ch.arenaChannelId]
                );

                return (
                  <div className="flex flex-wrap items-center gap-2">
                    {!isMirrored &&
                      (isOwnInspectChannel ? (
                        <select
                          aria-label="Channel mirror sync mode"
                          value={mirrorSyncMode}
                          onChange={(e) =>
                            setMirrorSyncMode(
                              e.target.value as "pull_mirror" | "bidirectional"
                            )
                          }
                          className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg"
                        >
                          <option value="pull_mirror">Pull Mirror</option>
                          <option value="bidirectional">Bidirectional</option>
                        </select>
                      ) : (
                        <span className="text-xs text-arena-fg-muted">
                          External mirror · excluded from quota
                        </span>
                      ))}
                    <MirrorChannelButton
                      isMirrored={isMirrored}
                      syncMode={
                        ch.localImport?.bridgeSyncMode ??
                        mirroredChannelIds[ch.arenaChannelId] ??
                        null
                      }
                      busy={syncingChannel}
                      size="compact"
                      label="Mirror channel"
                      onClick={() =>
                        void handleMirrorEntireChannel(ch, isMirrored)
                      }
                    />
                    <a
                      href={ch.arenaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1.5 text-xs text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                    >
                      <span>Are.na</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                );
              })()}
            </section>
          )}

          {syncChannelError && (
            <p role="alert" className="text-xs text-arena-private-fg">
              {syncChannelError}
            </p>
          )}

          {/* Empty State for User Inspection with 0 Public Channels */}
          {inspectResult?.kind === "user" &&
            inspectResult.user &&
            inspectResult.channels.length === 0 && (
              <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-10 text-center">
                <p className="text-xs text-arena-fg-secondary">
                  @{inspectResult.user.slug} has no public channels on Are.na.
                </p>
              </div>
            )}

          {/* Remote Channels List (for @user or search) */}
          {inspectResult && visibleInspectChannels.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-xs font-medium text-arena-fg-muted">
                Channels ({inspectResult.channels.length})
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {visibleInspectChannels.map((ch) => (
                  <div
                    key={ch.arenaChannelId}
                    className="flex flex-col justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border p-4 transition-colors hover:border-arena-border-strong"
                  >
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => submitInspectQuery(ch.slug)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-1.5 text-left text-sm font-medium hover:underline",
                          VISIBILITY_TEXT[ch.visibility]
                        )}
                      >
                        <ArenaIcon
                          name={VISIBILITY_ICON[ch.visibility]}
                          size={11}
                        />
                        <span className="truncate">{ch.title}</span>
                      </button>
                      <p className="arena-mono-axis flex flex-wrap items-center gap-x-1.5 text-[11px] text-arena-fg-muted">
                        <span>
                          {ch.ownerSlug ? `@${ch.ownerSlug}` : "Are.na"} ·{" "}
                          {ch.blockCount} blocks
                        </span>
                        {(ch.localImport?.imported ||
                          mirroredChannelIds[ch.arenaChannelId]) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <MirroredStatusBadge
                              compact
                              mode={
                                ch.localImport?.bridgeSyncMode ??
                                mirroredChannelIds[ch.arenaChannelId] ??
                                null
                              }
                              href={
                                ch.localImport?.imported
                                  ? `/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`
                                  : undefined
                              }
                              className="font-sans text-[11px]"
                            />
                          </>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                      <button
                        type="button"
                        onClick={() => submitInspectQuery(ch.slug)}
                        className="cursor-pointer text-arena-fg-secondary hover:text-arena-fg hover:underline"
                      >
                        Inspect
                      </button>
                      {(() => {
                        const rowMirrored = Boolean(
                          ch.localImport?.imported ||
                            mirroredChannelIds[ch.arenaChannelId]
                        );
                        return (
                          <MirrorChannelButton
                            isMirrored={rowMirrored}
                            syncMode={
                              ch.localImport?.bridgeSyncMode ??
                              mirroredChannelIds[ch.arenaChannelId] ??
                              null
                            }
                            busy={syncingChannel}
                            size="inline"
                            label="Mirror"
                            onClick={() =>
                              void handleMirrorEntireChannel(ch, rowMirrored)
                            }
                          />
                        );
                      })()}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Remote Blocks Grid */}
          {inspectResult && visibleInspectBlocks.length > 0 && (
            <section className="space-y-5">
              <div className="arena-block-grid">
                {visibleInspectBlocks.map((block) => (
                  <RemoteBlockTile
                    key={block.arenaBlockId}
                    block={block}
                    siblingIds={remoteBlockIds}
                    onJobQueued={handleJobQueued}
                  />
                ))}
              </div>
            </section>
          )}

          {inspectResult &&
            (inspectBatch.hasMore || inspectHasMoreRemote) && (
              <InfiniteScrollSentinel
                onIntersect={handleLoadMoreInspect}
                disabled={
                  inspectLoading || refreshingInspect || inspectLoadingMore
                }
                triggerKey={`${inspectBatch.visibleCount}|${totalLoadedInspectItems}|${inspectLoadedPage}`}
              />
            )}

          {inspectLoadingMore && (
            <p className="py-4 text-center text-xs text-arena-fg-muted">
              Loading more…
            </p>
          )}

          {/* Quiet Empty Prompt when no search yet */}
          {!inspectResult && !inspectLoading && !inspectError && (
            <section className="border-t border-arena-surface pt-8 text-xs text-arena-fg-muted">
              <p className="text-arena-fg-secondary">
                Paste an Are.na URL, slug, block ID, or{" "}
                <span className="arena-mono-axis">@username</span>.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <span className="text-arena-fg-subtle">Try:</span>
                {[
                  "are.na/are-na-team/arena-influences",
                  "@are-na",
                  "architecture",
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => submitInspectQuery(sample)}
                    className="arena-mono-axis cursor-pointer text-arena-fg-secondary underline underline-offset-4 hover:text-arena-fg"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
