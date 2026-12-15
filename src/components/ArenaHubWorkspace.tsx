"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  Globe,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Unlink,
  Upload,
  Wrench,
  X,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { MarkdownProse } from "@/components/MarkdownProse";
import { PaginationBar } from "@/components/PaginationBar";
import { QuietInfoPopover } from "@/components/QuietInfoPopover";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import {
  AUTOPILOT_INTERVAL_OPTIONS,
  DEFAULT_PRUNE_INTERVAL_MINUTES,
  DEFAULT_SYNC_INTERVAL_MINUTES,
  formatAutopilotInterval,
  type AutopilotIntervalMinutes,
} from "@/lib/autopilot";
import { isSafeHttpUrl } from "@/lib/media-url";
import { backdropVariants, glassModalVariants } from "@/lib/motion";
import { buildUrlWithParams, parsePageParam } from "@/lib/pagination";
import {
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
} from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockSummary,
  BridgeInspectResponse,
  BridgeJobStatus,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  BridgeSyncMode,
  PruneDryRunResponse,
  PruneRunResponse,
  QuotaSummaryResponse,
  RestoreArchivedConnectionResponse,
  SyncRunDirection,
  SyncStatusResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const DiscoveryCacheSettingsPanel = dynamic(
  () =>
    import("@/components/DiscoveryCacheSettingsPanel").then(
      (m) => m.DiscoveryCacheSettingsPanel
    ),
  { ssr: false }
);

const SYNC_STATUS_KEY = "/api/sync/status";
const SYNC_QUOTA_KEY = "/api/sync/quota";

type HubTab = "browse" | "sync" | "storage";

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

const SYNC_MODE_OPTIONS: Array<{ value: BridgeSyncMode; label: string }> = [
  { value: "none", label: "Local Only" },
  { value: "pull_mirror", label: "Pull Mirror" },
  { value: "bidirectional", label: "Bidirectional" },
];

export function resolveArenaHubTab(
  rawTab: string | null,
  rawQuery: string | null,
  hash?: string | null
): HubTab {
  if (rawQuery && rawQuery.trim().length > 0) {
    return "browse";
  }
  if (hash === "#discovery-cache") {
    return "storage";
  }
  if (rawTab === "sync" || rawTab === "storage" || rawTab === "browse") {
    return rawTab;
  }
  return "browse";
}

function getHostname(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "Never";
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatUpcomingTime(
  iso: string | null | undefined,
  intervalMinutes: number
): string {
  if (intervalMinutes <= 0) return "Off";
  if (!iso) return "Due on next tick";
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "Due on next tick";
  const diffMs = ms - Date.now();
  if (diffMs <= 60_000) return "within 1m";
  const diffMin = Math.ceil(diffMs / 60_000);
  if (diffMin < 60) return `in ${diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `in ${diffHr}h`;
  return `in ${Math.round(diffHr / 24)}d`;
}

function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "Running";
  const deltaMs = Math.max(
    0,
    new Date(finishedAt).getTime() - new Date(startedAt).getTime()
  );
  if (deltaMs < 1000) return `${deltaMs}ms`;
  const sec = Math.round(deltaMs / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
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
  return {
    id: `arena-${block.arenaBlockId}`,
    authorId: `arena-remote-${authorHandle}`,
    authorUsername: authorHandle,
    authorFullName: block.authorName || authorHandle,
    type: block.type,
    origin: "arena_bridged",
    title: block.title,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    sourceUrl: block.sourceUrl,
    embedHtml: block.embedHtml,
    altText: null,
    localFilePath: block.previewImageUrl || block.thumbnailUrl,
    thumbFilePath: block.thumbnailUrl || block.previewImageUrl,
    mimeType: block.attachmentContentType,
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
  const [imgFailed, setImgFailed] = useState(false);

  const imageUrl = isSafeHttpUrl(block.thumbnailUrl || block.previewImageUrl)
    ? block.thumbnailUrl || block.previewImageUrl
    : null;
  const safeSourceUrl = isSafeHttpUrl(block.sourceUrl) ? block.sourceUrl : null;
  const host = getHostname(safeSourceUrl);
  const displayTitle =
    block.title ||
    block.attachmentFilename ||
    host ||
    `Are.na ${block.type} #${block.arenaBlockId}`;

  const handleInspectClick = () => {
    openBlockModal(
      `arena-${block.arenaBlockId}`,
      siblingIds,
      undefined,
      toRemotePreviewBlockSummary(block)
    );
  };

  return (
    <article className="group relative flex flex-col">
      <div className="arena-block-cell relative overflow-hidden text-left">
        <button
          type="button"
          onClick={handleInspectClick}
          aria-label={`Open ${displayTitle}`}
          className="block h-full w-full cursor-pointer text-left focus:outline-none"
        >
          {block.type === "Image" && (
            <div className="flex h-full w-full items-center justify-center bg-arena-surface p-3">
              {imageUrl && !imgFailed ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={imageUrl}
                  alt={displayTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 text-center text-xs text-arena-fg-muted">
                  <ArenaIcon name="Asterisk" size={16} />
                  <span className="max-w-[160px] truncate">{displayTitle}</span>
                </div>
              )}
            </div>
          )}

          {block.type === "Text" && (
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

          {block.type === "Link" && (
            <div className="flex h-full w-full flex-col bg-arena-bg">
              {imageUrl && !imgFailed ? (
                <div className="relative flex-1 overflow-hidden bg-arena-surface">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={imageUrl}
                    alt={displayTitle}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setImgFailed(true)}
                    className="h-full w-full object-cover"
                  />
                </div>
              ) : (
                <div className="flex flex-1 flex-col justify-between p-5">
                  <Globe
                    className="h-4 w-4 text-arena-fg-muted"
                    aria-hidden="true"
                  />
                  <p className="line-clamp-5 text-xs leading-relaxed text-arena-fg-secondary">
                    {block.descriptionMd || block.contentMd || safeSourceUrl}
                  </p>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 border-t border-arena-border bg-arena-bg px-3 py-2 text-[11px] text-arena-fg-muted">
                <span className="arena-mono-axis truncate">
                  {host || "Link"}
                </span>
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </div>
            </div>
          )}

          {block.type === "Attachment" && (
            <div className="flex h-full w-full flex-col justify-between bg-arena-surface p-5">
              <div className="flex items-center justify-between text-xs text-arena-fg-muted">
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span className="arena-mono-axis uppercase">
                  {block.attachmentContentType?.split("/").pop()?.slice(0, 8) ||
                    "FILE"}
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
          )}

          {block.type === "Media" && (
            <div className="relative flex h-full w-full items-center justify-center bg-arena-surface">
              {imageUrl && !imgFailed ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={imageUrl}
                  alt={displayTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="p-5 text-center text-xs text-arena-fg-muted">
                  {displayTitle}
                </div>
              )}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-arena-fg/20">
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-arena-bg/80 bg-arena-bg/90 text-arena-fg">
                  <Play className="ml-0.5 h-4 w-4" aria-hidden="true" />
                </span>
              </div>
            </div>
          )}
        </button>

        {/* Quiet Hover Connect Overlay */}
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-1.5 p-2.5 transition-opacity duration-150",
            connectOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setConnectOpen((prev) => !prev);
            }}
            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg/95 px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
          >
            <span>Connect →</span>
          </button>

          <a
            href={block.arenaUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            title="Open block on Are.na"
            aria-label={`Open Are.na block #${block.arenaBlockId}`}
            className="pointer-events-auto inline-flex items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:bg-arena-surface"
          >
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      </div>

      {connectOpen && (
        <div className="absolute top-11 left-2.5 z-50">
          <BridgeConnectPopover
            arenaBlockId={block.arenaBlockId}
            blockTitle={displayTitle}
            open={connectOpen}
            onClose={() => setConnectOpen(false)}
            onJobQueued={onJobQueued}
          />
        </div>
      )}

      <div className="mt-2 flex items-baseline justify-between gap-2">
        <button
          type="button"
          onClick={handleInspectClick}
          className="min-w-0 flex-1 cursor-pointer truncate text-left text-xs font-medium text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-muted">
          {block.authorSlug ? `@${block.authorSlug}` : block.type}
        </span>
      </div>
    </article>
  );
}

export function ArenaHubWorkspace() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const {
    loading: authLoading,
    authenticated,
    user,
    arenaConnection,
    promptSignIn,
    refreshAuth,
  } = useAuth();

  const rawTabParam = searchParams.get("tab");
  const urlQuery = searchParams.get("q")?.trim() ?? "";
  const urlPage = parsePageParam(searchParams.get("page"));

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash === "#discovery-cache") {
      if (rawTabParam !== "storage") {
        router.replace("/bridge?tab=storage#discovery-cache", { scroll: false });
      }
      const timer = window.setTimeout(() => {
        const el = document.getElementById("discovery-cache");
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 120);
      return () => window.clearTimeout(timer);
    }
  }, [rawTabParam, router]);

  const activeTab = resolveArenaHubTab(rawTabParam, urlQuery, null);

  const navigateTab = useCallback(
    (nextTab: HubTab) => {
      const nextUrl = buildUrlWithParams(pathname, searchParams, {
        tab: nextTab === "browse" ? null : nextTab,
        q: nextTab === "browse" ? urlQuery || null : null,
        page: null,
      });
      router.push(nextUrl, { scroll: false });
    },
    [pathname, router, searchParams, urlQuery]
  );

  // --- Shared Sync & Quota Status (SWR hydrated) ---
  const cachedStatus =
    getCachedRoute<SyncStatusResponse | null>(SYNC_STATUS_KEY)?.data ?? null;
  const cachedQuota =
    getCachedRoute<QuotaSummaryResponse | null>(SYNC_QUOTA_KEY)?.data ?? null;

  const [status, setStatus] = useState<SyncStatusResponse | null>(cachedStatus);
  const [quota, setQuota] = useState<QuotaSummaryResponse | null>(cachedQuota);
  const [statusLoaded, setStatusLoaded] = useState(Boolean(cachedStatus));
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [triggerBusy, setTriggerBusy] = useState<SyncRunDirection | null>(null);
  const [forceFull, setForceFull] = useState(false);
  const [showAdvancedSync, setShowAdvancedSync] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [updatingChannelId, setUpdatingChannelId] = useState<string | null>(
    null
  );
  const [followedBusyId, setFollowedBusyId] = useState<string | null>(null);
  const [confirmRemoveFollowedId, setConfirmRemoveFollowedId] = useState<
    string | null
  >(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [showAllRuns, setShowAllRuns] = useState(false);

  // Inline PAT credential management
  const [manageTokenOpen, setManageTokenOpen] = useState(false);
  const [patInput, setPatInput] = useState("");
  const [patPhase, setPatPhase] = useState<
    "idle" | "verifying" | "disconnecting"
  >("idle");
  const [patError, setPatError] = useState<string | null>(null);

  // Quota & Auto-Prune state
  const [autoPruneDraft, setAutoPruneDraft] = useState(
    cachedQuota?.autoPruneEnabled ?? false
  );
  const [capDraft, setCapDraft] = useState(
    cachedQuota ? String(cachedQuota.onlineBlockCap) : "200"
  );
  const [highWaterDraft, setHighWaterDraft] = useState(
    cachedQuota ? String(cachedQuota.pruneHighWater) : "185"
  );
  const [lowWaterDraft, setLowWaterDraft] = useState(
    cachedQuota ? String(cachedQuota.pruneLowWater) : "160"
  );
  const [savingQuotaPrefs, setSavingQuotaPrefs] = useState(false);
  const [quotaPrefsNotice, setQuotaPrefsNotice] = useState<string | null>(null);
  const [quotaPrefsError, setQuotaPrefsError] = useState<string | null>(null);

  // Autopilot schedule state
  const [savingAutopilotField, setSavingAutopilotField] = useState<
    null | "sync" | "prune" | "autoPruneEnabled" | "autoSyncNewChannels"
  >(null);
  const [autopilotNotice, setAutopilotNotice] = useState<string | null>(null);
  const [autopilotError, setAutopilotError] = useState<string | null>(null);

  // Dry-Run Preview Modal & Confirmed Prune Execution
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunData, setDryRunData] = useState<PruneDryRunResponse | null>(
    null
  );
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [pruneRunning, setPruneRunning] = useState(false);

  // --- Browse & Mirror State ---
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
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [refreshingInspect, setRefreshingInspect] = useState(false);
  const [writeEnabled, setWriteEnabled] = useState(false);
  const [mirrorSyncMode, setMirrorSyncMode] = useState<
    "pull_mirror" | "bidirectional"
  >("pull_mirror");
  const [syncingChannel, setSyncingChannel] = useState(false);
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

  const inspectRequestKey = urlQuery ? `${urlQuery}|${urlPage}` : "";
  const inspectLoading =
    Boolean(urlQuery) && inspectLoadedKey !== inspectRequestKey;

  const hydrateQuotaDrafts = useCallback((q: QuotaSummaryResponse) => {
    setAutoPruneDraft(q.autoPruneEnabled);
    setCapDraft(String(q.onlineBlockCap));
    setHighWaterDraft(String(q.pruneHighWater));
    setLowWaterDraft(String(q.pruneLowWater));
  }, []);

  const fetchSyncStatus = useCallback(
    async (force = false) => {
      if (force) {
        invalidateRouteCache("/api/sync");
      }
      const applyStatus = (data: SyncStatusResponse | null) => {
        setStatus(data);
        if (typeof data?.writeEnabled === "boolean") {
          setWriteEnabled(data.writeEnabled);
        }
        setStatusError(null);
        setStatusLoaded(true);
      };
      const applyQuota = (quotaData: QuotaSummaryResponse | null) => {
        if (!quotaData) return;
        setQuota(quotaData);
        hydrateQuotaDrafts(quotaData);
      };

      try {
        const [statusData, quotaData] = await Promise.all([
          fetchRouteSWR<SyncStatusResponse | null>(
            SYNC_STATUS_KEY,
            async () => {
              const statusRes = await fetch(SYNC_STATUS_KEY, {
                cache: "no-store",
              });
              if (statusRes.status === 401) {
                return null;
              }
              const data = (await statusRes.json()) as SyncStatusResponse & {
                error?: string;
              };
              if (!statusRes.ok) {
                throw new Error(
                  data.error ?? "Unable to load Are.na sync status."
                );
              }
              return data;
            },
            { force, onUpdate: applyStatus }
          ),
          fetchRouteSWR<QuotaSummaryResponse | null>(
            SYNC_QUOTA_KEY,
            async () => {
              const quotaRes = await fetch(SYNC_QUOTA_KEY, {
                cache: "no-store",
              });
              if (!quotaRes.ok) return null;
              return (await quotaRes.json()) as QuotaSummaryResponse;
            },
            { force, onUpdate: applyQuota }
          ),
        ]);
        applyStatus(statusData);
        if (statusData === null) {
          setQuota(null);
        } else {
          applyQuota(quotaData);
        }
      } catch (err) {
        setStatusError(
          err instanceof Error
            ? err.message
            : "Network error while loading Are.na sync status."
        );
        setStatusLoaded(true);
      }
    },
    [hydrateQuotaDrafts]
  );

  const fetchJobs = useCallback(async () => {
    try {
      const res = await fetch("/api/bridge/sync?limit=12", {
        cache: "no-store",
      });
      const data = (await res.json()) as {
        jobs?: BridgeJobStatus[];
        writeEnabled?: boolean;
        redisUnavailable?: boolean;
        error?: string;
      };
      if (typeof data.writeEnabled === "boolean") {
        setWriteEnabled(data.writeEnabled);
      }
      if (res.status === 503 || data.redisUnavailable) {
        setRedisOfflineNotice(
          data.error ??
            "Redis 7 is offline. Live inspection works, while background mirror jobs require Redis."
        );
        return;
      }
      if (res.ok) {
        setRedisOfflineNotice(null);
        setJobs(data.jobs ?? []);
      }
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      void fetchSyncStatus();
      void fetchJobs();
    });
    return () => {
      cancelled = true;
    };
  }, [authLoading, authenticated, fetchSyncStatus, fetchJobs]);

  const hasActiveRun = Boolean(
    status?.runs.some(
      (run) => run.status === "queued" || run.status === "running"
    )
  );

  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = window.setInterval(() => {
      void fetchSyncStatus(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, fetchSyncStatus]);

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
    const interval = window.setInterval(() => {
      void fetchJobs();
    }, 2000);
    return () => window.clearInterval(interval);
  }, [hasRunningJobs, fetchJobs]);

  const dryRunDialogRef = useRef<HTMLDivElement>(null);

  const handleCloseDryRun = useCallback(() => {
    if (!pruneRunning) {
      setDryRunOpen(false);
    }
  }, [pruneRunning]);

  useModalAccessibility({
    containerRef: dryRunDialogRef,
    open: dryRunOpen,
    onClose: handleCloseDryRun,
  });

  // --- Browse & Mirror URL-synced Inspect ---
  useEffect(() => {
    if (!urlQuery) {
      return;
    }
    let cancelled = false;
    const currentKey = `${urlQuery}|${urlPage}`;

    fetch(
      `/api/bridge/inspect?q=${encodeURIComponent(urlQuery)}&page=${urlPage}&per=24`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        const data = (await res.json()) as BridgeInspectResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (typeof data.writeEnabled === "boolean") {
          setWriteEnabled(data.writeEnabled);
        }
        if (!res.ok) {
          setInspectError(data.error ?? "Unable to inspect Are.na target.");
          setInspectResult(null);
          return;
        }
        setInspectError(null);
        setSyncChannelError(null);
        setInspectResult(data);
      })
      .catch(() => {
        if (!cancelled) {
          setInspectError("Network error contacting /api/bridge/inspect.");
          setInspectResult(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInspectLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [urlQuery, urlPage]);

  const submitInspectQuery = useCallback(
    (queryStr: string, targetPage = 1) => {
      const trimmed = queryStr.trim();
      if (!trimmed) return;
      const nextUrl = buildUrlWithParams(pathname, searchParams, {
        tab: null,
        q: trimmed,
        page: targetPage > 1 ? targetPage : null,
      });
      router.push(nextUrl, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const handleInspectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitInspectQuery(inputQuery, 1);
  };

  const handleRefreshInspectFromArena = async () => {
    if (!urlQuery || refreshingInspect) return;
    setRefreshingInspect(true);
    setInspectError(null);
    try {
      const res = await fetch(
        `/api/bridge/inspect?q=${encodeURIComponent(urlQuery)}&page=${urlPage}&per=24&refresh=1`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as BridgeInspectResponse & {
        error?: string;
      };
      if (typeof data.writeEnabled === "boolean") {
        setWriteEnabled(data.writeEnabled);
      }
      if (!res.ok) {
        setInspectError(data.error ?? "Unable to refresh from Are.na.");
        return;
      }
      setInspectResult(data);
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
    channel: BridgeRemoteChannelPreview
  ) => {
    if (!authenticated) {
      promptSignIn("mirror an Are.na channel into loc.al");
      return;
    }
    setSyncingChannel(true);
    setSyncChannelError(null);
    try {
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
      const data = (await res.json()) as {
        job?: BridgeJobStatus;
        redisUnavailable?: boolean;
        error?: string;
      };
      if (!res.ok || !data.job) {
        setSyncChannelError(
          data.error ?? "Unable to enqueue channel mirror job."
        );
        if (res.status === 503 || data.redisUnavailable) {
          setRedisOfflineNotice(
            data.error ??
              "Redis 7 is offline. Start Redis and the BullMQ worker to mirror channels."
          );
        }
        return;
      }
      handleJobQueued(data.job);
    } catch {
      setSyncChannelError("Network error while enqueuing channel mirror.");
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
      const data = (await res.json()) as {
        blocks?: BlockSummary[];
        error?: string;
      };
      if (!res.ok) {
        setLocalBlocksError(data.error ?? "Unable to load local blocks.");
        setLocalBlocks([]);
        return;
      }
      setLocalBlocksError(null);
      const pushable = (data.blocks ?? []).filter((b) => b.type !== "Channel");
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
      const data = (await res.json()) as {
        job?: BridgeJobStatus;
        redisUnavailable?: boolean;
        error?: string;
      };
      if (!res.ok || !data.job) {
        setPushError(data.error ?? "Unable to enqueue push-to-arena job.");
        if (res.status === 503 || data.redisUnavailable) {
          setRedisOfflineNotice(data.error ?? "Redis 7 is offline.");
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

  // --- Sync & Account Actions ---
  const handleTriggerSync = async (direction: SyncRunDirection) => {
    if (!authenticated && !status) {
      promptSignIn("sync your Are.na account");
      return;
    }
    if (!effectiveConnected) {
      navigateTab("sync");
      setManageTokenOpen(true);
      setActionError("Connect an Are.na Personal Access Token first to sync.");
      return;
    }
    if (hasActiveRun) {
      setActionError(null);
      setActionNotice("Sync already in progress — reusing active run.");
      await fetchSyncStatus(true);
      return;
    }
    setTriggerBusy(direction);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction, forceFull }),
      });
      const data = (await res.json()) as {
        coalesced?: boolean;
        notice?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to trigger sync.");
        return;
      }
      setActionNotice(
        data.notice ??
          (data.coalesced
            ? "Sync already in progress — reusing active run."
            : direction === "pull"
              ? "Are.na pull sync queued."
              : direction === "push"
                ? "Are.na push sync queued."
                : "Are.na sync queued.")
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/blocks");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error while triggering sync.");
    } finally {
      setTriggerBusy(null);
    }
  };

  const handleConnectPat = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = patInput.trim();
    if (trimmed.length < 10) {
      setPatError("Paste a valid Are.na Personal Access Token.");
      return;
    }
    setPatPhase("verifying");
    setPatError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/auth/arena/pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: trimmed }),
      });
      const data = (await res.json().catch(() => null)) as {
        arenaConnection?: { arenaUsername?: string | null };
        warning?: string | null;
        error?: string;
      } | null;
      if (!res.ok || !data?.arenaConnection) {
        setPatError(data?.error ?? "Are.na rejected this token.");
        return;
      }
      setPatInput("");
      setManageTokenOpen(false);
      setActionNotice(
        data.warning ||
          `Connected Are.na account @${data.arenaConnection.arenaUsername || "are.na"}.`
      );
      invalidateRouteCache("/api/arena");
      invalidateRouteCache("/api/channels");
      await Promise.all([refreshAuth(), fetchSyncStatus(true)]);
    } catch {
      setPatError("Network error verifying token with Are.na.");
    } finally {
      setPatPhase("idle");
    }
  };

  const handleDisconnectArena = async () => {
    setPatPhase("disconnecting");
    setPatError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/auth/arena", { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setPatError(data?.error ?? "Unable to disconnect Are.na token.");
        return;
      }
      setManageTokenOpen(false);
      setActionNotice("Disconnected Are.na token.");
      invalidateRouteCache("/api/arena");
      await Promise.all([refreshAuth(), fetchSyncStatus(true)]);
    } catch {
      setPatError("Network error while disconnecting.");
    } finally {
      setPatPhase("idle");
    }
  };

  const handleRepairOwnership = async () => {
    setRepairBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/repair-ownership", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as {
        channelsRepaired?: number;
        blocksRepaired?: number;
        remoteUsersCreated?: number;
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to repair synced attribution.");
        return;
      }
      const chCount = data.channelsRepaired ?? 0;
      const blCount = data.blocksRepaired ?? 0;
      const userCount = data.remoteUsersCreated ?? 0;
      setActionNotice(
        chCount === 0 && blCount === 0 && userCount === 0
          ? "All synced channel and block attributions are already accurate."
          : `Repaired attribution for ${chCount} channels, ${blCount} blocks, and ${userCount} remote authors.`
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/feed");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error while repairing attribution.");
    } finally {
      setRepairBusy(false);
    }
  };

  const handleUpdateChannelSync = async (
    channelSlug: string,
    channelId: string,
    patch: { bridgeSyncMode?: BridgeSyncMode; protectFromPrune?: boolean }
  ) => {
    setUpdatingChannelId(channelId);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch(
        `/api/channels/${encodeURIComponent(channelSlug)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to update channel sync setting.");
        return;
      }
      invalidateRouteCache("/api/channels");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error while updating channel sync setting.");
    } finally {
      setUpdatingChannelId(null);
    }
  };

  const handleToggleFollowedPause = async (
    channelId: string,
    currentlyPaused: boolean
  ) => {
    setFollowedBusyId(channelId);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch(
        `/api/sync/followed/${encodeURIComponent(channelId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paused: !currentlyPaused }),
        }
      );
      const data = (await res.json()) as { error?: string; paused?: boolean };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to update followed mirror.");
        return;
      }
      setActionNotice(
        data.paused
          ? "Paused mirroring for followed channel."
          : "Resumed pull mirroring for followed channel."
      );
      invalidateRouteCache("/api/channels");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error updating followed mirror.");
    } finally {
      setFollowedBusyId(null);
    }
  };

  const handleRemoveFollowedMirror = async (channelId: string) => {
    setFollowedBusyId(channelId);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch(
        `/api/sync/followed/${encodeURIComponent(channelId)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as {
        removed?: boolean;
        removedChannelTitle?: string;
        removedOrphanBlocks?: number;
        preservedCollectedBlocks?: number;
        removedMediaFiles?: number;
        freedBytes?: number;
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to remove followed mirror.");
        return;
      }
      setConfirmRemoveFollowedId(null);
      const freedLabel =
        data.freedBytes && data.freedBytes > 0
          ? `, ${(data.freedBytes / (1024 * 1024)).toFixed(data.freedBytes >= 1024 * 1024 ? 1 : 2)} MB local media freed`
          : "";
      setActionNotice(
        `Removed local mirror “${data.removedChannelTitle || "channel"}” (${data.removedOrphanBlocks ?? 0} uncollected blocks cleared${freedLabel}; ${data.preservedCollectedBlocks ?? 0} blocks in your channels preserved; Are.na untouched).`
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/blocks");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error removing followed mirror.");
    } finally {
      setFollowedBusyId(null);
    }
  };

  const handleResolveConflict = async (
    payload:
      | { action: "keep_local"; blockId: string }
      | { action: "accept_remote"; blockId: string },
    key: string
  ) => {
    setResolvingId(key);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to resolve conflict.");
        return;
      }
      setActionNotice(
        payload.action === "keep_local"
          ? "Kept local version and queued push to Are.na."
          : "Applied remote Are.na metadata."
      );
      invalidateRouteCache("/api/blocks");
      invalidateRouteCache("/api/channels");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error resolving conflict.");
    } finally {
      setResolvingId(null);
    }
  };

  const handleRestoreArchived = async (connectionId: string, key: string) => {
    setResolvingId(key);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch(
        `/api/sync/restore/${encodeURIComponent(connectionId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = (await res.json()) as RestoreArchivedConnectionResponse & {
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to restore block to Are.na.");
        return;
      }
      setActionNotice(
        data.notice ??
          "Restored block onto Are.na and shielded it from auto-pruning."
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/blocks");
      await fetchSyncStatus(true);
    } catch {
      setActionError("Network error restoring archived block.");
    } finally {
      setResolvingId(null);
    }
  };

  // --- Autopilot Schedule Actions ---
  const handleUpdateAutopilotPreference = async (
    field: "sync" | "prune" | "autoPruneEnabled" | "autoSyncNewChannels",
    payload: {
      syncIntervalMinutes?: AutopilotIntervalMinutes;
      pruneIntervalMinutes?: AutopilotIntervalMinutes;
      autoPruneEnabled?: boolean;
      autoSyncNewChannels?: boolean;
    },
    successMessage: string
  ) => {
    setSavingAutopilotField(field);
    setAutopilotError(null);
    setAutopilotNotice(null);
    if (field === "prune" || field === "autoPruneEnabled") {
      setQuotaPrefsError(null);
      setQuotaPrefsNotice(null);
    }
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        const errMsg = data.error ?? "Unable to update autopilot schedule.";
        setAutopilotError(errMsg);
        if (field === "prune" || field === "autoPruneEnabled") {
          setQuotaPrefsError(errMsg);
        }
        return;
      }
      setAutopilotNotice(successMessage);
      if (field === "prune" || field === "autoPruneEnabled") {
        setQuotaPrefsNotice(successMessage);
      }
      await Promise.all([fetchSyncStatus(true), refreshAuth()]);
    } catch {
      const errMsg = "Network error updating autopilot schedule.";
      setAutopilotError(errMsg);
      if (field === "prune" || field === "autoPruneEnabled") {
        setQuotaPrefsError(errMsg);
      }
    } finally {
      setSavingAutopilotField(null);
    }
  };

  // --- Quota & Auto-Prune Actions ---
  const handleSaveQuotaPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuotaPrefsError(null);
    setQuotaPrefsNotice(null);

    const onlineBlockCap = Number.parseInt(capDraft, 10);
    const pruneHighWater = Number.parseInt(highWaterDraft, 10);
    const pruneLowWater = Number.parseInt(lowWaterDraft, 10);

    if (
      !Number.isInteger(onlineBlockCap) ||
      onlineBlockCap < 20 ||
      onlineBlockCap > 10000
    ) {
      setQuotaPrefsError("Online cap must be between 20 and 10,000.");
      return;
    }
    if (
      !Number.isInteger(pruneHighWater) ||
      pruneHighWater < 10 ||
      pruneHighWater > onlineBlockCap
    ) {
      setQuotaPrefsError(
        "High-water trigger must be between 10 and the online cap."
      );
      return;
    }
    if (
      !Number.isInteger(pruneLowWater) ||
      pruneLowWater < 5 ||
      pruneLowWater >= pruneHighWater
    ) {
      setQuotaPrefsError(
        "Low-water target must be at least 5 and below the high-water trigger."
      );
      return;
    }

    setSavingQuotaPrefs(true);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoPruneEnabled: autoPruneDraft,
          onlineBlockCap,
          pruneHighWater,
          pruneLowWater,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setQuotaPrefsError(data.error ?? "Unable to save quota policy.");
        return;
      }
      setQuotaPrefsNotice("Online pruning policy saved.");
      await Promise.all([fetchSyncStatus(true), refreshAuth()]);
    } catch {
      setQuotaPrefsError("Network error saving quota policy.");
    } finally {
      setSavingQuotaPrefs(false);
    }
  };

  const handleOpenDryRun = async () => {
    setDryRunOpen(true);
    setDryRunLoading(true);
    setDryRunError(null);
    setDryRunData(null);
    try {
      const res = await fetch("/api/sync/prune/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as PruneDryRunResponse & {
        error?: string;
      };
      if (!res.ok) {
        setDryRunError(data.error ?? "Unable to compute dry-run preview.");
        return;
      }
      setDryRunData(data);
    } catch {
      setDryRunError("Network error computing dry-run preview.");
    } finally {
      setDryRunLoading(false);
    }
  };

  const handleConfirmManualPrune = async () => {
    setPruneRunning(true);
    setDryRunError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/prune/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmedAfterDryRun: true }),
      });
      const data = (await res.json()) as PruneRunResponse & { error?: string };
      if (!res.ok) {
        setDryRunError(data.error ?? data.notice ?? "Unable to run prune.");
        return;
      }
      setDryRunOpen(false);
      setActionNotice(
        data.notice ??
          `Pruned ${data.prunedCount} oldest online connections. All local blocks remain intact.`
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/blocks");
      await fetchSyncStatus(true);
    } catch {
      setDryRunError("Network error running prune.");
    } finally {
      setPruneRunning(false);
    }
  };

  const credential = status?.credential ?? arenaConnection ?? null;
  const effectiveConnected = Boolean(credential?.connected);
  const isReadOnly = credential?.scope === "read";
  const ownerUsername = user?.username ?? "local";
  const lastRun = status?.runs[0] ?? null;
  const readBucket = status?.rateLimit.buckets["read-minute"] ?? null;
  const ownedOnlineCount =
    quota?.effectiveOnlineCount ??
    quota?.activeOnlineLocalCount ??
    status?.stats.ownedSyncedBlocks ??
    0;
  const onlineBlockCap = quota?.onlineBlockCap ?? 200;
  const externalExcludedCount =
    quota?.externalSyncedBlockCount ?? status?.stats.externalSyncedBlocks ?? 0;
  const quotaPct = Math.min(
    100,
    Math.round((ownedOnlineCount / Math.max(1, onlineBlockCap)) * 100)
  );

  const remoteBlockIds = useMemo(
    () => (inspectResult?.blocks ?? []).map((b) => `arena-${b.arenaBlockId}`),
    [inspectResult]
  );

  const totalRemotePages = useMemo(() => {
    if (!inspectResult) return 1;
    const meta = inspectResult.meta;
    if (meta && meta.totalCount > 0 && meta.per > 0) {
      return Math.max(
        1,
        Math.ceil(meta.totalCount / meta.per),
        meta.hasMorePages ? urlPage + 1 : urlPage
      );
    }
    if (meta?.hasMorePages) {
      return urlPage + 1;
    }
    return Math.max(1, urlPage);
  }, [inspectResult, urlPage]);

  const visibleRuns = showAllRuns
    ? (status?.runs ?? [])
    : (status?.runs ?? []).slice(0, 5);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="mx-auto max-w-[1440px] px-[65px] py-[35px] max-[900px]:px-6 max-[520px]:p-[15px] max-[520px]:pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))]">
        {/* Compact Top Status Strip */}
        <header className="flex flex-col justify-between gap-4 border-b border-arena-border pb-5 md:flex-row md:items-end">
          <div className="min-w-0 space-y-2">
            <h1 className="flex items-center gap-1.5 text-lg font-medium tracking-tight text-arena-fg">
              <Link
                href="/"
                className="text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                loc.al
              </Link>
              <span className="text-arena-fg-subtle" aria-hidden="true">
                /
              </span>
              <span>Are.na</span>
            </h1>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-arena-fg-muted">
              <span
                className={cn(
                  "font-medium",
                  effectiveConnected ? "text-arena-fg" : "text-arena-fg-muted"
                )}
              >
                {effectiveConnected
                  ? `@${credential?.arenaUsername || "are.na"}`
                  : "Not connected"}
              </span>

              <span aria-hidden="true" className="text-arena-fg-subtle">
                ·
              </span>

              <span className="arena-mono-axis tabular-nums">
                Online:{" "}
                <span className="text-arena-fg">
                  {ownedOnlineCount} / {onlineBlockCap}
                </span>
              </span>

              {readBucket && (
                <>
                  <span aria-hidden="true" className="text-arena-fg-subtle">
                    ·
                  </span>
                  <span className="arena-mono-axis tabular-nums">
                    API:{" "}
                    <span className="text-arena-fg">
                      {readBucket.remaining} / {readBucket.limit}
                    </span>
                  </span>
                </>
              )}

              {lastRun && (
                <>
                  <span aria-hidden="true" className="text-arena-fg-subtle">
                    ·
                  </span>
                  <span className="arena-mono-axis">
                    Last sync {formatRelativeTime(lastRun.finishedAt || lastRun.startedAt)}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              disabled={triggerBusy !== null || hasActiveRun}
              onClick={() => void handleTriggerSync("bidirectional")}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  (triggerBusy !== null || hasActiveRun) && "animate-spin"
                )}
                aria-hidden="true"
              />
              <span>
                {triggerBusy !== null || hasActiveRun
                  ? "Syncing…"
                  : "Sync Now"}
              </span>
            </button>
          </div>
        </header>

        {/* 3 Hairline Tabs */}
        <nav
          aria-label="Are.na hub sections"
          className="flex items-center gap-6 overflow-x-auto border-b border-arena-border"
        >
          {(
            [
              { id: "browse", label: "Browse & Mirror" },
              {
                id: "sync",
                label:
                  status && status.conflicts.length > 0
                    ? `Sync & Accounts (${status.conflicts.length})`
                    : "Sync & Accounts",
              },
              { id: "storage", label: "Quota & Cache" },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => navigateTab(tab.id)}
                className={cn(
                  "-mb-px cursor-pointer whitespace-nowrap border-b-2 py-3 text-xs font-medium transition-colors",
                  active
                    ? "border-arena-fg text-arena-fg"
                    : "border-transparent text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Shared Feedback Banners */}
        {(actionNotice || actionError || statusError || redisOfflineNotice) && (
          <div className="mt-5 space-y-2">
            {actionNotice && (
              <div className="flex items-center justify-between gap-3 border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
                <span>{actionNotice}</span>
                <button
                  type="button"
                  onClick={() => setActionNotice(null)}
                  aria-label="Dismiss notice"
                  className="cursor-pointer opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
            {(actionError || statusError) && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 border border-arena-private-border bg-arena-private-bg px-4 py-2.5 text-xs text-arena-private-fg"
              >
                <span>{actionError || statusError}</span>
                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    setStatusError(null);
                  }}
                  aria-label="Dismiss error"
                  className="cursor-pointer opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
            {redisOfflineNotice && activeTab === "browse" && (
              <div className="border border-arena-border bg-arena-surface px-4 py-2.5 text-xs text-arena-fg-secondary">
                {redisOfflineNotice}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB 1: BROWSE & MIRROR                                           */}
        {/* ================================================================ */}
        {activeTab === "browse" && (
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
                  className="space-y-3 border border-arena-border bg-arena-surface p-4 text-xs"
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
                      className="border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg"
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
                      className="border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg"
                    />
                    <button
                      type="submit"
                      disabled={
                        pushingBlock ||
                        !selectedLocalBlockId ||
                        !pushTargetChannel.trim()
                      }
                      className="cursor-pointer border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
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
                <div className="border border-arena-border bg-arena-surface/60">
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
                  className="border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg"
                >
                  {inspectError}
                </p>
              )}
            </section>

            {/* Local-First Vault Cache Notice + Optional Refresh from Are.na */}
            {inspectResult?.servedFromLocalCache && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-arena-border pb-3 text-xs text-arena-fg-muted">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium text-arena-fg">
                    Synced locally
                  </span>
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
                  <span>Served from local vault (0 Are.na API calls)</span>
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
                      refreshingInspect && "animate-spin"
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

            {/* Remote Channel Header */}
            {inspectResult?.channel && (
              <section className="flex flex-col justify-between gap-4 border-y border-arena-border py-5 md:flex-row md:items-center">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
                    <span className={VISIBILITY_TEXT[inspectResult.channel.visibility]}>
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
                  const myArenaId = status?.credential?.arenaUserId ?? null;
                  const myArenaHandle =
                    status?.credential?.arenaUsername?.trim().toLowerCase() ?? null;
                  const isOwnInspectChannel =
                    (myArenaId !== null &&
                      ch.ownerArenaUserId !== null &&
                      ch.ownerArenaUserId !== undefined &&
                      ch.ownerArenaUserId === myArenaId) ||
                    (myArenaHandle !== null &&
                      Boolean(ch.ownerSlug) &&
                      ch.ownerSlug!.trim().toLowerCase() === myArenaHandle);

                  return (
                    <div className="flex flex-wrap items-center gap-2">
                      {isOwnInspectChannel ? (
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
                        <span className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-2.5 py-1.5 text-[11px] text-arena-fg-secondary">
                          Pull Mirror · External owner · 0 quota impact
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={syncingChannel}
                        onClick={() => void handleMirrorEntireChannel(ch)}
                        className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {syncingChannel ? "Queueing…" : "Mirror Channel"}
                        </span>
                      </button>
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

            {/* Remote Channels List (for @user or search) */}
            {inspectResult && inspectResult.channels.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-xs font-medium text-arena-fg-muted">
                  Channels ({inspectResult.channels.length})
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {inspectResult.channels.map((ch) => (
                    <div
                      key={ch.arenaChannelId}
                      className="flex flex-col justify-between gap-3 border border-arena-border p-4 transition-colors hover:border-arena-border-strong"
                    >
                      <div className="space-y-1">
                        <button
                          type="button"
                          onClick={() => submitInspectQuery(ch.slug, 1)}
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
                        <p className="arena-mono-axis text-[11px] text-arena-fg-muted">
                          {ch.ownerSlug ? `@${ch.ownerSlug}` : "Are.na"} ·{" "}
                          {ch.blockCount} blocks
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                        <button
                          type="button"
                          onClick={() => submitInspectQuery(ch.slug, 1)}
                          className="cursor-pointer text-arena-fg-secondary hover:text-arena-fg hover:underline"
                        >
                          Inspect
                        </button>
                        <button
                          type="button"
                          disabled={syncingChannel}
                          onClick={() => void handleMirrorEntireChannel(ch)}
                          className="cursor-pointer font-medium text-arena-fg hover:underline disabled:opacity-50"
                        >
                          Mirror →
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Remote Blocks Grid */}
            {inspectResult && inspectResult.blocks.length > 0 && (
              <section className="space-y-5">
                <div className="arena-grid">
                  {inspectResult.blocks.map((block) => (
                    <RemoteBlockTile
                      key={block.arenaBlockId}
                      block={block}
                      siblingIds={remoteBlockIds}
                      onJobQueued={handleJobQueued}
                    />
                  ))}
                </div>

                <PaginationBar
                  page={urlPage}
                  totalPages={totalRemotePages}
                  itemLabel="blocks"
                  onPageChange={(nextPage) =>
                    submitInspectQuery(urlQuery, nextPage)
                  }
                  getPageHref={(p) =>
                    buildUrlWithParams(pathname, searchParams, {
                      tab: null,
                      q: urlQuery,
                      page: p > 1 ? p : null,
                    })
                  }
                />
              </section>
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
                      onClick={() => submitInspectQuery(sample, 1)}
                      className="arena-mono-axis cursor-pointer text-arena-fg-secondary underline underline-offset-4 hover:text-arena-fg"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB 2: SYNC & ACCOUNTS                                           */}
        {/* ================================================================ */}
        {activeTab === "sync" && (
          <div className="mt-6 space-y-10">
            {/* Compact Inline PAT / OAuth Row */}
            <section className="space-y-4 border-b border-arena-border pb-6">
              {!authenticated && !status && statusLoaded ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-sm font-medium text-arena-fg">
                    Sign in to manage Are.na sync
                  </h2>
                  <Link
                    href="/login?next=/bridge?tab=sync"
                    className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg"
                  >
                    <span>Sign in</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              ) : effectiveConnected && !manageTokenOpen ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                    <KeyRound
                      className="h-3.5 w-3.5 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-arena-fg">
                      @{credential?.arenaUsername || "are.na"}
                    </span>
                    <span aria-hidden="true" className="text-arena-fg-subtle">
                      ·
                    </span>
                    <span className="text-arena-fg-muted">
                      {credential?.authMethod === "oauth2"
                        ? "OAuth 2.0"
                        : "Personal Access Token"}
                    </span>
                    <span aria-hidden="true" className="text-arena-fg-subtle">
                      ·
                    </span>
                    <span className="text-arena-fg-muted">
                      {credential?.scope === "write"
                        ? "Read & write"
                        : "Read-only"}
                    </span>
                    {credential?.arenaTier && (
                      <>
                        <span
                          aria-hidden="true"
                          className="text-arena-fg-subtle"
                        >
                          ·
                        </span>
                        <span className="text-arena-fg-muted capitalize">
                          {credential.arenaTier}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-arena-fg-subtle">
                      ·
                    </span>
                    <span className="text-arena-fg-subtle">
                      Encrypted server-side
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPatError(null);
                      setManageTokenOpen(true);
                    }}
                    className="cursor-pointer text-xs text-arena-fg-secondary underline underline-offset-4 hover:text-arena-fg"
                  >
                    Manage token
                  </button>
                </div>
              ) : (
                <form onSubmit={handleConnectPat} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
                      <KeyRound
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>
                        {effectiveConnected
                          ? `Update token for @${credential?.arenaUsername || "are.na"}`
                          : "Connect your Are.na account"}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <a
                        href="https://www.are.na/settings/personal-access-tokens"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
                      >
                        <span>Generate PAT on Are.na</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                      {effectiveConnected && (
                        <button
                          type="button"
                          onClick={() => setManageTokenOpen(false)}
                          className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                        >
                          Close
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="password"
                      autoComplete="off"
                      value={patInput}
                      onChange={(e) => setPatInput(e.target.value)}
                      placeholder="Paste Are.na Personal Access Token…"
                      className="flex-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={
                        patPhase !== "idle" || patInput.trim().length < 10
                      }
                      className="cursor-pointer whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
                    >
                      {patPhase === "verifying"
                        ? "Verifying…"
                        : effectiveConnected
                          ? "Save Token"
                          : "Connect"}
                    </button>
                    {effectiveConnected && (
                      <button
                        type="button"
                        disabled={patPhase !== "idle"}
                        onClick={() => void handleDisconnectArena()}
                        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border px-3 py-1.5 text-xs text-arena-fg-muted hover:border-arena-private-border hover:text-arena-private-fg disabled:opacity-50"
                      >
                        <Unlink className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {patPhase === "disconnecting"
                            ? "Disconnecting…"
                            : "Disconnect"}
                        </span>
                      </button>
                    )}
                  </div>
                  {patError && (
                    <p role="alert" className="text-xs text-arena-private-fg">
                      {patError}
                    </p>
                  )}
                </form>
              )}
            </section>

            {status && (
              <>
                {/* Autopilot Archive, Sync & Prune Schedule */}
                {(() => {
                  const autopilot = status.autopilot;
                  const syncInterval = (autopilot?.syncIntervalMinutes ??
                    DEFAULT_SYNC_INTERVAL_MINUTES) as AutopilotIntervalMinutes;
                  const pruneInterval = (autopilot?.pruneIntervalMinutes ??
                    quota?.pruneIntervalMinutes ??
                    DEFAULT_PRUNE_INTERVAL_MINUTES) as AutopilotIntervalMinutes;
                  const autoPruneActive =
                    quota?.autoPruneEnabled ??
                    autopilot?.autoPruneEnabled ??
                    false;
                  const autoMirrorNewChannels =
                    autopilot?.autoSyncNewChannels ?? false;
                  const lastAutoSyncAt = autopilot?.lastAutoSyncAt ?? null;
                  const nextAutoSyncAt = autopilot?.nextAutoSyncAt ?? null;
                  const lastAutoPruneAt =
                    autopilot?.lastAutoPruneAt ??
                    quota?.lastAutoPruneAt ??
                    null;
                  const nextAutoPruneAt =
                    autopilot?.nextAutoPruneAt ??
                    quota?.nextAutoPruneAt ??
                    null;

                  return (
                    <section className="space-y-5 border-b border-arena-surface pb-6">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h2 className="text-sm font-medium text-arena-fg">
                          Autopilot
                        </h2>
                        <span className="arena-mono-axis text-xs tabular-nums text-arena-fg-muted">
                          Sync {formatAutopilotInterval(syncInterval)} · Prune{" "}
                          {autoPruneActive
                            ? formatAutopilotInterval(pruneInterval)
                            : "Paused"}
                        </span>
                      </div>

                      <div className="grid gap-6 md:grid-cols-2">
                        {/* Sync Interval Selector */}
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <span className="text-xs font-medium text-arena-fg">
                              Are.na Sync Interval
                            </span>
                            <span className="arena-mono-axis text-[11px] tabular-nums text-arena-fg-muted">
                              Last: {formatRelativeTime(lastAutoSyncAt)} · Next:{" "}
                              {formatUpcomingTime(nextAutoSyncAt, syncInterval)}
                            </span>
                          </div>
                          <div
                            role="radiogroup"
                            aria-label="Are.na sync interval"
                            className="flex flex-wrap gap-1.5"
                          >
                            {AUTOPILOT_INTERVAL_OPTIONS.map((opt) => {
                              const selected = syncInterval === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  role="radio"
                                  aria-checked={selected}
                                  disabled={savingAutopilotField !== null}
                                  onClick={() =>
                                    void handleUpdateAutopilotPreference(
                                      "sync",
                                      { syncIntervalMinutes: opt.value },
                                      opt.value === 0
                                        ? "Scheduled Are.na sync paused."
                                        : `Are.na sync scheduled every ${opt.label}.`
                                    )
                                  }
                                  className={cn(
                                    "arena-mono-axis min-h-[34px] min-w-[44px] cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-1 text-xs tabular-nums transition-colors disabled:opacity-50",
                                    selected
                                      ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                                      : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                                  )}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Auto-Prune Interval Selector */}
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <span className="text-xs font-medium text-arena-fg">
                              Auto-Prune Check Interval
                            </span>
                            <span className="arena-mono-axis text-[11px] tabular-nums text-arena-fg-muted">
                              Last: {formatRelativeTime(lastAutoPruneAt)} ·
                              Next:{" "}
                              {autoPruneActive
                                ? formatUpcomingTime(
                                    nextAutoPruneAt,
                                    pruneInterval
                                  )
                                : "Paused"}
                            </span>
                          </div>
                          <div
                            role="radiogroup"
                            aria-label="Auto-prune check interval"
                            className="flex flex-wrap gap-1.5"
                          >
                            {AUTOPILOT_INTERVAL_OPTIONS.map((opt) => {
                              const selected = pruneInterval === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  role="radio"
                                  aria-checked={selected}
                                  disabled={savingAutopilotField !== null}
                                  onClick={() =>
                                    void handleUpdateAutopilotPreference(
                                      "prune",
                                      { pruneIntervalMinutes: opt.value },
                                      opt.value === 0
                                        ? "Scheduled auto-prune checks paused."
                                        : `Auto-prune checks scheduled every ${opt.label}.`
                                    )
                                  }
                                  className={cn(
                                    "arena-mono-axis min-h-[34px] min-w-[44px] cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-1 text-xs tabular-nums transition-colors disabled:opacity-50",
                                    selected
                                      ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                                      : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                                  )}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                          {!autoPruneActive && pruneInterval > 0 && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-arena-fg-muted">
                              <span>
                                Auto-pruning is currently off in Quota &amp;
                                Cache.
                              </span>
                              <button
                                type="button"
                                disabled={savingAutopilotField !== null}
                                onClick={() =>
                                  void handleUpdateAutopilotPreference(
                                    "autoPruneEnabled",
                                    { autoPruneEnabled: true },
                                    "Automatic save-and-prune enabled."
                                  )
                                }
                                className="cursor-pointer text-arena-fg underline underline-offset-4 hover:text-arena-fg-secondary disabled:opacity-50"
                              >
                                Turn on auto-pruning
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Secondary opt-in: uploading newly created local channels */}
                      <div className="border-t border-arena-border pt-4">
                        <label
                          className={cn(
                            "flex items-start gap-2.5 text-xs",
                            status.writeEnabled
                              ? "cursor-pointer text-arena-fg"
                              : "cursor-not-allowed text-arena-fg-muted"
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={autoMirrorNewChannels}
                            disabled={
                              !status.writeEnabled ||
                              savingAutopilotField !== null
                            }
                            onChange={(e) =>
                              void handleUpdateAutopilotPreference(
                                "autoSyncNewChannels",
                                { autoSyncNewChannels: e.target.checked },
                                e.target.checked
                                  ? "Newly created local channels will auto-mirror to Are.na."
                                  : "Newly created local channels will stay local-only."
                              )
                            }
                            className="mt-0.5 h-3.5 w-3.5 accent-current"
                          />
                          <span className="space-y-0.5">
                            <span className="block font-medium">
                              Auto-mirror newly created local channels to Are.na
                            </span>
                            <span className="block text-[11px] text-arena-fg-muted">
                              {status.writeEnabled
                                ? "Opt-in only. When off, channels created in loc.al stay local-only until you switch their sync mode."
                                : "Requires a verified read & write Are.na token. New loc.al channels stay local-only."}
                            </span>
                          </span>
                        </label>
                      </div>

                      {autopilotNotice && (
                        <p className="text-xs text-arena-open-fg">
                          {autopilotNotice}
                        </p>
                      )}
                      {autopilotError && (
                        <p role="alert" className="text-xs text-arena-private-fg">
                          {autopilotError}
                        </p>
                      )}
                    </section>
                  );
                })()}

                {/* Quiet Utility Bar: Repair Attribution + Optional Advanced Sync */}
                <section className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={repairBusy}
                      onClick={() => void handleRepairOwnership()}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border px-3 py-1.5 text-xs text-arena-fg transition-colors hover:border-arena-border-strong disabled:opacity-50"
                    >
                      <Wrench className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                      <span>
                        {repairBusy ? "Repairing…" : "Repair attribution"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowAdvancedSync((prev) => !prev)}
                      className="cursor-pointer text-arena-fg-muted hover:text-arena-fg hover:underline"
                    >
                      {showAdvancedSync
                        ? "Hide sync options"
                        : "Sync options"}
                    </button>
                  </div>

                  {showAdvancedSync && (
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg-muted">
                        <input
                          type="checkbox"
                          checked={forceFull}
                          onChange={(e) => setForceFull(e.target.checked)}
                          className="h-3.5 w-3.5 accent-current"
                        />
                        <span>Force full re-scan</span>
                      </label>
                      <button
                        type="button"
                        disabled={triggerBusy !== null}
                        onClick={() => void handleTriggerSync("pull")}
                        className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg hover:border-arena-border-strong disabled:opacity-50"
                      >
                        Pull only
                      </button>
                      <button
                        type="button"
                        disabled={triggerBusy !== null || isReadOnly}
                        onClick={() => void handleTriggerSync("push")}
                        className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg hover:border-arena-border-strong disabled:opacity-40"
                      >
                        Push only
                      </button>
                    </div>
                  )}
                </section>

                {/* Metadata Conflicts (Rendered ONLY when conflicts.length > 0) */}
                {status.conflicts.length > 0 && (
                  <section className="space-y-4 border-t border-arena-private-border pt-6">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className="h-4 w-4 text-arena-private-fg"
                        aria-hidden="true"
                      />
                      <h2 className="text-sm font-medium text-arena-fg">
                        Conflicts ({status.conflicts.length})
                      </h2>
                    </div>

                    <div className="divide-y divide-arena-border border-y border-arena-border">
                      {status.conflicts.map((item) => {
                        const busy = resolvingId === `conflict-${item.blockId}`;
                        return (
                          <div key={item.blockId} className="space-y-3 py-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2">
                                <Link
                                  href={`/block/${item.blockId}`}
                                  className="font-medium text-arena-fg hover:underline"
                                >
                                  {item.local.title || `Untitled ${item.type}`}
                                </Link>
                                <span className="arena-mono-axis text-arena-fg-muted">
                                  {item.type}
                                  {item.arenaBlockId
                                    ? ` · #${item.arenaBlockId}`
                                    : ""}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleResolveConflict(
                                      {
                                        action: "keep_local",
                                        blockId: item.blockId,
                                      },
                                      `conflict-${item.blockId}`
                                    )
                                  }
                                  className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-2.5 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                                >
                                  Keep Local
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleResolveConflict(
                                      {
                                        action: "accept_remote",
                                        blockId: item.blockId,
                                      },
                                      `conflict-${item.blockId}`
                                    )
                                  }
                                  className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg hover:border-arena-border-strong disabled:opacity-50"
                                >
                                  Accept Remote
                                </button>
                              </div>
                            </div>

                            <div className="grid gap-4 text-xs md:grid-cols-2">
                              <div className="border-l-2 border-arena-border pl-3">
                                <p className="arena-mono-axis text-[10px] uppercase text-arena-fg-subtle">
                                  Local · {formatRelativeTime(item.local.updatedAt)}
                                </p>
                                <p className="mt-1 font-medium text-arena-fg">
                                  {item.local.title || "(untitled)"}
                                </p>
                                {item.local.descriptionMd && (
                                  <p className="mt-0.5 line-clamp-2 text-arena-fg-secondary">
                                    {item.local.descriptionMd}
                                  </p>
                                )}
                              </div>
                              <div className="border-l-2 border-arena-border pl-3">
                                <p className="arena-mono-axis text-[10px] uppercase text-arena-fg-subtle">
                                  Are.na
                                  {item.remote.remoteUpdatedAt
                                    ? ` · ${formatRelativeTime(item.remote.remoteUpdatedAt)}`
                                    : ""}
                                </p>
                                <p className="mt-1 font-medium text-arena-fg">
                                  {item.remote.title || "(untitled)"}
                                </p>
                                {item.remote.descriptionMd && (
                                  <p className="mt-0.5 line-clamp-2 text-arena-fg-secondary">
                                    {item.remote.descriptionMd}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* My Synced Channels */}
                <section className="space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-sm font-medium text-arena-fg">
                      My Synced Channels
                    </h2>
                    <span className="arena-mono-axis text-xs tabular-nums text-arena-fg-muted">
                      {status.channels.length} channels
                    </span>
                  </div>

                  {status.channels.length === 0 ? (
                    <p className="border-t border-arena-surface py-6 text-xs text-arena-fg-muted">
                      No owned channels yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto border-y border-arena-border">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                            <th className="py-2.5 pr-4">Channel</th>
                            <th className="px-3 py-2.5 text-right">Blocks</th>
                            <th className="px-3 py-2.5">Last Synced</th>
                            <th className="px-3 py-2.5">Sync Mode</th>
                            <th className="py-2.5 pl-3 text-center">Shield</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-arena-border">
                          {status.channels.map((ch) => {
                            const busy = updatingChannelId === ch.id;
                            return (
                              <tr
                                key={ch.id}
                                className="transition-colors hover:bg-arena-surface/40"
                              >
                                <td className="max-w-[260px] py-3 pr-4">
                                  <Link
                                    href={`/${encodeURIComponent(ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                                    className="flex items-center gap-2 font-medium hover:underline"
                                  >
                                    <span className={VISIBILITY_TEXT[ch.visibility]}>
                                      <ArenaIcon
                                        name={VISIBILITY_ICON[ch.visibility]}
                                        size={11}
                                      />
                                    </span>
                                    <span
                                      className={cn(
                                        "truncate",
                                        VISIBILITY_TEXT[ch.visibility]
                                      )}
                                    >
                                      {ch.title}
                                    </span>
                                  </Link>
                                </td>
                                <td className="arena-mono-axis px-3 py-3 text-right tabular-nums text-arena-fg-secondary">
                                  {ch.blockCount}
                                </td>
                                <td className="arena-mono-axis whitespace-nowrap px-3 py-3 text-arena-fg-muted">
                                  {formatRelativeTime(ch.lastSyncedAt)}
                                </td>
                                <td className="px-3 py-3">
                                  <div
                                    role="group"
                                    aria-label={`Sync mode for ${ch.title}`}
                                    className="inline-flex border border-arena-border bg-arena-surface p-0.5"
                                  >
                                    {SYNC_MODE_OPTIONS.map((opt) => {
                                      const active =
                                        ch.bridgeSyncMode === opt.value;
                                      return (
                                        <button
                                          key={opt.value}
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleUpdateChannelSync(
                                              ch.slug,
                                              ch.id,
                                              { bridgeSyncMode: opt.value }
                                            )
                                          }
                                          className={cn(
                                            "cursor-pointer whitespace-nowrap px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50",
                                            active
                                              ? "bg-arena-fg text-arena-bg"
                                              : "text-arena-fg-muted hover:text-arena-fg"
                                          )}
                                        >
                                          {opt.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </td>
                                <td className="py-3 pl-3 text-center">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(ch.protectFromPrune)}
                                    disabled={busy}
                                    aria-label={`Shield ${ch.title} from online pruning`}
                                    onChange={(e) =>
                                      void handleUpdateChannelSync(
                                        ch.slug,
                                        ch.id,
                                        { protectFromPrune: e.target.checked }
                                      )
                                    }
                                    className="h-3.5 w-3.5 cursor-pointer accent-current"
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* Followed / Other Users' Synced Channels */}
                <section className="space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-sm font-medium text-arena-fg">
                      Followed Channels
                    </h2>
                    <span className="arena-mono-axis text-xs tabular-nums text-arena-fg-muted">
                      {(status.followedChannels ?? []).length} followed · Read-only · 0 quota
                    </span>
                  </div>

                  {(status.followedChannels ?? []).length === 0 ? (
                    <p className="border-t border-arena-surface py-6 text-xs text-arena-fg-muted">
                      No followed channels mirrored yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto border-y border-arena-border">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                            <th className="py-2.5 pr-4">Channel</th>
                            <th className="px-3 py-2.5">Owner</th>
                            <th className="px-3 py-2.5 text-right">Blocks</th>
                            <th className="px-3 py-2.5">Last Synced</th>
                            <th className="py-2.5 pl-3 text-right">Mirror</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-arena-border">
                          {(status.followedChannels ?? []).map((ch) => {
                            const busy = followedBusyId === ch.id;
                            const isPaused = ch.bridgeSyncMode === "none";
                            const confirmingRemove =
                              confirmRemoveFollowedId === ch.id;
                            return (
                              <tr
                                key={ch.id}
                                className="transition-colors hover:bg-arena-surface/40"
                              >
                                <td className="max-w-[260px] py-3 pr-4">
                                  <Link
                                    href={`/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                                    className="flex items-center gap-2 font-medium hover:underline"
                                  >
                                    <span className={VISIBILITY_TEXT[ch.visibility]}>
                                      <ArenaIcon
                                        name={VISIBILITY_ICON[ch.visibility]}
                                        size={11}
                                      />
                                    </span>
                                    <span
                                      className={cn(
                                        "truncate",
                                        VISIBILITY_TEXT[ch.visibility]
                                      )}
                                    >
                                      {ch.title}
                                    </span>
                                  </Link>
                                </td>
                                <td className="px-3 py-3">
                                  <Link
                                    href={`/${encodeURIComponent(ch.ownerUsername)}`}
                                    className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                                  >
                                    @{ch.ownerUsername}
                                  </Link>
                                </td>
                                <td className="arena-mono-axis px-3 py-3 text-right tabular-nums text-arena-fg-secondary">
                                  {ch.blockCount}
                                </td>
                                <td className="arena-mono-axis whitespace-nowrap px-3 py-3 text-arena-fg-muted">
                                  {isPaused
                                    ? "Paused"
                                    : formatRelativeTime(ch.lastSyncedAt)}
                                </td>
                                <td className="whitespace-nowrap py-3 pl-3 text-right">
                                  {confirmingRemove ? (
                                    <span className="inline-flex items-center gap-2">
                                      <span className="text-[11px] text-arena-fg-muted">
                                        Local disk only · Are.na untouched
                                      </span>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void handleRemoveFollowedMirror(ch.id)
                                        }
                                        className="cursor-pointer font-medium text-arena-private-fg hover:underline disabled:opacity-50"
                                      >
                                        {busy ? "Removing…" : "Remove local"}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          setConfirmRemoveFollowedId(null)
                                        }
                                        className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                                      >
                                        Cancel
                                      </button>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-3">
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void handleToggleFollowedPause(
                                            ch.id,
                                            isPaused
                                          )
                                        }
                                        className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-secondary hover:text-arena-fg hover:underline disabled:opacity-50"
                                      >
                                        <Pause
                                          className="h-3 w-3"
                                          aria-hidden="true"
                                        />
                                        <span>
                                          {isPaused
                                            ? "Resume mirror"
                                            : "Pause mirror"}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          setConfirmRemoveFollowedId(ch.id)
                                        }
                                        className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-muted hover:text-arena-private-fg hover:underline disabled:opacity-50"
                                      >
                                        <Trash2
                                          className="h-3 w-3"
                                          aria-hidden="true"
                                        />
                                        <span>Remove mirror</span>
                                      </button>
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* Archived Local-Only Vault */}
                <section className="space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Archive
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <h2 className="text-sm font-medium text-arena-fg">
                        Archived Local-Only Vault
                      </h2>
                    </div>
                    <span className="arena-mono-axis text-xs tabular-nums text-arena-fg-muted">
                      {status.archivedConnections.length} archived
                    </span>
                  </div>

                  {status.archivedConnections.length === 0 ? (
                    <p className="border-t border-arena-surface py-5 text-xs text-arena-fg-muted">
                      No archived items yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto border-y border-arena-border">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                            <th className="py-2.5 pr-4">Block</th>
                            <th className="px-3 py-2.5">Channel</th>
                            <th className="px-3 py-2.5">Archived</th>
                            <th className="py-2.5 pl-3 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-arena-border">
                          {status.archivedConnections.map((item) => {
                            const busy =
                              resolvingId === `restore-${item.connectionId}`;
                            return (
                              <tr key={item.connectionId}>
                                <td className="max-w-[260px] py-2.5 pr-4">
                                  <Link
                                    href={`/block/${item.blockId}`}
                                    className="truncate font-medium text-arena-fg hover:underline"
                                  >
                                    {item.blockTitle ||
                                      `Untitled ${item.blockType}`}
                                  </Link>
                                </td>
                                <td className="px-3 py-2.5">
                                  <Link
                                    href={`/${encodeURIComponent(item.ownerUsername)}/${encodeURIComponent(item.channelSlug)}`}
                                    className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                                  >
                                    {item.channelTitle}
                                  </Link>
                                </td>
                                <td className="arena-mono-axis whitespace-nowrap px-3 py-2.5 text-arena-fg-muted">
                                  {formatRelativeTime(
                                    item.onlinePrunedAt || item.connectedAt
                                  )}
                                </td>
                                <td className="whitespace-nowrap py-2.5 pl-3 text-right">
                                  <button
                                    type="button"
                                    disabled={isReadOnly || busy}
                                    onClick={() =>
                                      void handleRestoreArchived(
                                        item.connectionId,
                                        `restore-${item.connectionId}`
                                      )
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 text-arena-fg hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    <RotateCcw
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>
                                      {busy
                                        ? "Restoring…"
                                        : "Restore to Are.na"}
                                    </span>
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* Recent Sync Runs (Compact 5-row list + Show more) */}
                <section className="space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h2 className="text-sm font-medium text-arena-fg">
                      Recent Sync Runs
                    </h2>
                    <span className="arena-mono-axis text-xs tabular-nums text-arena-fg-muted">
                      {status.runs.length} recorded
                    </span>
                  </div>

                  {status.runs.length === 0 ? (
                    <p className="border-t border-arena-border py-5 text-xs text-arena-fg-muted">
                      No sync runs yet.
                    </p>
                  ) : (
                    <>
                      <div className="overflow-x-auto border-y border-arena-border">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                              <th className="py-2 pr-3">Direction</th>
                              <th className="px-3 py-2">Status</th>
                              <th className="px-3 py-2 text-right">Channels</th>
                              <th className="px-3 py-2 text-right">Pulled</th>
                              <th className="px-3 py-2 text-right">Pushed</th>
                              <th className="px-3 py-2 text-right">Duration</th>
                              <th className="py-2 pl-3 text-right">Started</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-arena-border">
                            {visibleRuns.map((run) => (
                              <tr key={run.id}>
                                <td className="py-2.5 pr-3 capitalize text-arena-fg">
                                  {run.direction}
                                </td>
                                <td
                                  className={cn(
                                    "arena-mono-axis px-3 py-2.5 capitalize",
                                    run.status === "failed"
                                      ? "text-arena-private-fg"
                                      : "text-arena-fg-secondary"
                                  )}
                                >
                                  {run.status}
                                </td>
                                <td className="arena-mono-axis px-3 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                                  {run.channelsSynced}
                                </td>
                                <td className="arena-mono-axis px-3 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                                  {run.blocksPulled}
                                </td>
                                <td className="arena-mono-axis px-3 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                                  {run.blocksPushed}
                                </td>
                                <td className="arena-mono-axis px-3 py-2.5 text-right tabular-nums text-arena-fg-muted">
                                  {formatDuration(run.startedAt, run.finishedAt)}
                                </td>
                                <td className="arena-mono-axis whitespace-nowrap py-2.5 pl-3 text-right text-arena-fg-muted">
                                  {formatRelativeTime(run.startedAt)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {status.runs.length > 5 && (
                        <button
                          type="button"
                          onClick={() => setShowAllRuns((prev) => !prev)}
                          className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                        >
                          {showAllRuns
                            ? "Show fewer runs"
                            : `Show all ${status.runs.length} runs`}
                        </button>
                      )}
                    </>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* TAB 3: QUOTA & CACHE                                             */}
        {/* ================================================================ */}
        {activeTab === "storage" && (
          <div className="mt-6 space-y-10">
            {/* Online Auto-Pruning Policy (Authored Blocks Only) */}
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-medium text-arena-fg">
                    Auto-Prune
                  </h2>
                  <QuietInfoPopover
                    label="Auto-Prune SHA-256 safety gate"
                    title="4-Check Safety Gate"
                    items={[
                      "1. Local file exists on disk",
                      "2. Verified non-zero byte size",
                      "3. Matching SHA-256 checksum",
                      "4. Authored & unshielded only",
                    ]}
                  />
                </div>
                <span className="arena-mono-axis text-xs tabular-nums text-arena-fg">
                  {ownedOnlineCount}/{onlineBlockCap} online · Prune @{" "}
                  {highWaterDraft || "185"} · Reset to{" "}
                  {lowWaterDraft || "160"}
                </span>
              </div>

              {/* Clean Hairline Meter */}
              <div className="space-y-2">
                <div
                  className="h-1.5 w-full overflow-hidden bg-arena-surface"
                  role="progressbar"
                  aria-label="Authored online blocks quota"
                  aria-valuenow={ownedOnlineCount}
                  aria-valuemin={0}
                  aria-valuemax={onlineBlockCap}
                >
                  <div
                    className={cn(
                      "h-full transition-all duration-300",
                      quotaPct >= 90 ? "bg-arena-private-fg" : "bg-arena-fg"
                    )}
                    style={{ width: `${quotaPct}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
                  <span className="arena-mono-axis tabular-nums">
                    {externalExcludedCount} external excluded
                  </span>
                  {quota && (
                    <span className="arena-mono-axis inline-flex items-center gap-1 tabular-nums">
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      <span>{quota.skippedProtectedCount} shielded</span>
                    </span>
                  )}
                </div>
              </div>

              <form onSubmit={handleSaveQuotaPrefs} className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-arena-fg">
                    <input
                      type="checkbox"
                      checked={autoPruneDraft}
                      onChange={(e) => setAutoPruneDraft(e.target.checked)}
                      className="h-3.5 w-3.5 accent-current"
                    />
                    <span>Enable auto-pruning</span>
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="block text-arena-fg-muted">Online Cap</span>
                    <input
                      type="number"
                      min={20}
                      max={10000}
                      value={capDraft}
                      onChange={(e) => setCapDraft(e.target.value)}
                      className="arena-mono-axis w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="block text-arena-fg-muted">
                      High-Water Trigger
                    </span>
                    <input
                      type="number"
                      min={10}
                      max={10000}
                      value={highWaterDraft}
                      onChange={(e) => setHighWaterDraft(e.target.value)}
                      className="arena-mono-axis w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="block text-arena-fg-muted">
                      Low-Water Target
                    </span>
                    <input
                      type="number"
                      min={5}
                      max={10000}
                      value={lowWaterDraft}
                      onChange={(e) => setLowWaterDraft(e.target.value)}
                      className="arena-mono-axis w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </label>
                </div>

                {/* Auto-Prune Check Interval Preset Row */}
                {(() => {
                  const pruneInterval = (quota?.pruneIntervalMinutes ??
                    status?.autopilot?.pruneIntervalMinutes ??
                    DEFAULT_PRUNE_INTERVAL_MINUTES) as AutopilotIntervalMinutes;
                  const lastPrune =
                    quota?.lastAutoPruneAt ??
                    status?.autopilot?.lastAutoPruneAt ??
                    null;
                  const nextPrune =
                    quota?.nextAutoPruneAt ??
                    status?.autopilot?.nextAutoPruneAt ??
                    null;
                  return (
                    <div className="space-y-2 border-t border-arena-border pt-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-xs font-medium text-arena-fg">
                          Auto-Prune Check Interval
                        </span>
                        <span className="arena-mono-axis text-[11px] tabular-nums text-arena-fg-muted">
                          Last: {formatRelativeTime(lastPrune)} · Next:{" "}
                          {autoPruneDraft
                            ? formatUpcomingTime(nextPrune, pruneInterval)
                            : "Paused"}
                        </span>
                      </div>
                      <div
                        role="radiogroup"
                        aria-label="Quota auto-prune check interval"
                        className="flex flex-wrap gap-1.5"
                      >
                        {AUTOPILOT_INTERVAL_OPTIONS.map((opt) => {
                          const selected = pruneInterval === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              disabled={savingAutopilotField !== null}
                              onClick={() =>
                                void handleUpdateAutopilotPreference(
                                  "prune",
                                  { pruneIntervalMinutes: opt.value },
                                  opt.value === 0
                                    ? "Scheduled auto-prune checks paused."
                                    : `Auto-prune checks scheduled every ${opt.label}.`
                                )
                              }
                              className={cn(
                                "arena-mono-axis min-h-[34px] min-w-[44px] cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-1 text-xs tabular-nums transition-colors disabled:opacity-50",
                                selected
                                  ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                                  : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                              )}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenDryRun()}
                      className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border px-3 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                    >
                      Dry-Run Preview
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={savingQuotaPrefs}
                    className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
                  >
                    {savingQuotaPrefs ? "Saving…" : "Save Policy"}
                  </button>
                </div>

                {quotaPrefsNotice && (
                  <p className="text-xs text-arena-open-fg">
                    {quotaPrefsNotice}
                  </p>
                )}
                {quotaPrefsError && (
                  <p role="alert" className="text-xs text-arena-private-fg">
                    {quotaPrefsError}
                  </p>
                )}
              </form>
            </section>

            {/* Streamlined Discovery Cache Section (#discovery-cache) */}
            <DiscoveryCacheSettingsPanel embedded />
          </div>
        )}
      </main>

      {/* Dry-Run Preview & Confirmed Prune Modal */}
      <AnimatePresence>
      {dryRunOpen && (
        <motion.div
          key="dry-run-prune-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Online prune dry-run preview"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !pruneRunning) {
              setDryRunOpen(false);
            }
          }}
        >
          <LiquidGlassSurface
            ref={dryRunDialogRef}
            variant="modal"
            variants={glassModalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="arena-liquid-glass max-h-[85dvh] w-full max-w-xl overflow-y-auto rounded-2xl text-arena-fg"
          >
            <div className="flex items-center justify-between border-b border-arena-border px-5 py-3.5">
              <h2 className="text-sm font-medium text-arena-fg">
                Auto-Prune Dry-Run Preview
              </h2>
              <button
                type="button"
                disabled={pruneRunning}
                onClick={() => setDryRunOpen(false)}
                aria-label="Close"
                className="cursor-pointer p-1 text-arena-fg-muted hover:text-arena-fg"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              {dryRunLoading ? (
                <p className="py-6 text-center text-arena-fg-muted">
                  Checking local disk verification and prune candidates…
                </p>
              ) : dryRunError ? (
                <p role="alert" className="text-arena-private-fg">
                  {dryRunError}
                </p>
              ) : dryRunData ? (
                <>
                  <p className="text-arena-fg-secondary">
                    {dryRunData.eligibleToPrune.length === 0
                      ? "Your authored online block count is within budget. No connections need pruning."
                      : `${dryRunData.eligibleToPrune.length} oldest verified connections will be removed from Are.na while staying archived locally.`}
                  </p>
                  {dryRunData.eligibleToPrune.length > 0 && (
                    <div className="max-h-64 divide-y divide-arena-border overflow-y-auto border-y border-arena-border">
                      {dryRunData.eligibleToPrune.map((c) => (
                        <div
                          key={c.connectionId}
                          className="flex items-center justify-between gap-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-arena-fg">
                              {c.blockTitle || `Untitled ${c.blockType}`}
                            </p>
                            <p className="truncate text-[11px] text-arena-fg-muted">
                              {c.channelTitle}
                            </p>
                          </div>
                          <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
                            {c.eligible ? "SHA-256 verified" : "Skipped"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      disabled={pruneRunning}
                      onClick={() => setDryRunOpen(false)}
                      className="cursor-pointer px-3 py-1.5 text-arena-fg-muted hover:text-arena-fg"
                    >
                      Close
                    </button>
                    {dryRunData.eligibleToPrune.length > 0 && (
                      <button
                        type="button"
                        disabled={pruneRunning || isReadOnly}
                        onClick={() => void handleConfirmManualPrune()}
                        className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 font-medium text-arena-bg disabled:opacity-50"
                      >
                        {pruneRunning ? "Pruning…" : "Run Prune"}
                      </button>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </LiquidGlassSurface>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}
