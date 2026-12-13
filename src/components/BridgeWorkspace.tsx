"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Play,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import { MarkdownProse } from "@/components/MarkdownProse";
import { TopBar } from "@/components/TopBar";
import { isSafeHttpUrl } from "@/lib/media-url";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockSummary,
  BridgeInspectResponse,
  BridgeJobStatus,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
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

const VISIBILITY_SURFACE: Record<ChannelVisibility, string> = {
  open: "arena-channel-open",
  closed: "arena-channel-closed",
  private: "arena-channel-private",
};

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

function formatJobSummary(job: BridgeJobStatus): string {
  if (typeof job.progress === "object" && job.progress.message) {
    return job.progress.message;
  }
  if (job.failedReason) {
    return job.failedReason;
  }
  if (job.name === "bridge-block") {
    const id = job.data?.arenaBlockId;
    return `Mirror Are.na block #${String(id ?? "")}`;
  }
  if (job.name === "sync-channel") {
    const ch = job.data?.channelInput;
    return `Sync Are.na channel “${String(ch ?? "")}”`;
  }
  if (job.name === "push-to-arena") {
    const target = job.data?.targetArenaChannel;
    return `Push local block to “${String(target ?? "")}”`;
  }
  return job.name;
}

interface RemoteBlockTileProps {
  block: BridgeRemoteBlockPreview;
  onJobQueued: (job: BridgeJobStatus) => void;
}

function RemoteBlockTile({ block, onJobQueued }: RemoteBlockTileProps) {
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

  return (
    <article className="group relative flex flex-col">
      <div className="arena-block-cell relative overflow-hidden text-left">
        {/* IMAGE */}
        {block.type === "Image" && (
          <div className="flex h-full w-full items-center justify-center bg-arena-surface p-3">
            {imageUrl && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={imageUrl}
                alt={displayTitle}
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

        {/* TEXT */}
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

        {/* LINK */}
        {block.type === "Link" && (
          <div className="flex h-full w-full flex-col bg-arena-bg">
            {imageUrl && !imgFailed ? (
              <div className="relative flex-1 overflow-hidden bg-arena-surface">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imageUrl}
                  alt={displayTitle}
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

        {/* ATTACHMENT */}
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

        {/* MEDIA */}
        {block.type === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-arena-surface">
            {imageUrl && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={imageUrl}
                alt={displayTitle}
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

        {/* Hover Actions Overlay */}
        <div
          className={cn(
            "absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-1.5 p-2.5 transition-opacity duration-150",
            connectOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          )}
        >
          <button
            type="button"
            onClick={() => setConnectOpen((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[3px] border border-arena-border-strong bg-arena-bg/95 px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
          >
            <span>Connect to Local Board</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>

          <a
            href={block.arenaUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open block on Are.na"
            aria-label={`Open Are.na block #${block.arenaBlockId}`}
            className="inline-flex items-center justify-center rounded-[3px] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:bg-arena-surface"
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
        <a
          href={block.arenaUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="min-w-0 flex-1 truncate text-xs font-medium text-arena-fg hover:underline"
        >
          {displayTitle}
        </a>
        <div className="flex shrink-0 items-center gap-2 text-[11px] text-arena-fg-muted">
          <a
            href={block.arenaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="whitespace-nowrap hover:text-arena-fg hover:underline"
          >
            ↗ Are.na
          </a>
          <span>{block.type}</span>
        </div>
      </div>
    </article>
  );
}

export function BridgeWorkspace() {
  const searchParams = useSearchParams();
  const initialUrlQuery = searchParams.get("q")?.trim() ?? "";
  const lastAutoQueriedRef = useRef<string>("");
  const { authenticated, arenaConnection, promptSignIn } = useAuth();
  const [inputQuery, setInputQuery] = useState(initialUrlQuery);
  const [activeQuery, setActiveQuery] = useState("");
  const [page, setPage] = useState(1);

  const [inspectResult, setInspectResult] =
    useState<BridgeInspectResponse | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [writeEnabled, setWriteEnabled] = useState(false);

  const [syncMode, setSyncMode] = useState<"pull_mirror" | "bidirectional">(
    "pull_mirror"
  );
  const [syncingChannel, setSyncingChannel] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [jobs, setJobs] = useState<BridgeJobStatus[]>([]);
  const [redisOfflineNotice, setRedisOfflineNotice] = useState<string | null>(
    null
  );

  // Push local block panel state (shown when server personal access token is configured)
  const [pushDrawerOpen, setPushDrawerOpen] = useState(false);
  const [localBlocks, setLocalBlocks] = useState<BlockSummary[]>([]);
  const [localBlocksError, setLocalBlocksError] = useState<string | null>(null);
  const [selectedLocalBlockId, setSelectedLocalBlockId] = useState("");
  const [pushTargetChannel, setPushTargetChannel] = useState("");
  const [pushingBlock, setPushingBlock] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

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
            "Redis 7 is offline. Start Redis and the BullMQ worker to queue mirroring and sync jobs."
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

  // Initial capability + recent jobs fetch
  useEffect(() => {
    let cancelled = false;
    fetch("/api/bridge/sync?limit=12", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as {
          jobs?: BridgeJobStatus[];
          writeEnabled?: boolean;
          redisUnavailable?: boolean;
          error?: string;
        };
        if (cancelled) return;
        if (typeof data.writeEnabled === "boolean") {
          setWriteEnabled(data.writeEnabled);
        }
        if (res.status === 503 || data.redisUnavailable) {
          setRedisOfflineNotice(
            data.error ??
              "Redis 7 is offline. Live Are.na inspection works, while background mirroring and sync require Redis."
          );
          return;
        }
        if (res.ok) {
          setRedisOfflineNotice(null);
          setJobs(data.jobs ?? []);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  // Poll BullMQ jobs while any job is waiting, active, or delayed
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

  const runInspect = useCallback(async (rawQuery: string, targetPage = 1) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) return;

    setInputQuery(trimmed);
    setActiveQuery(trimmed);
    setPage(targetPage);
    setInspectLoading(true);
    setInspectError(null);
    setSyncError(null);

    try {
      const res = await fetch(
        `/api/bridge/inspect?q=${encodeURIComponent(trimmed)}&page=${targetPage}&per=24`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as BridgeInspectResponse & {
        error?: string;
      };
      if (typeof data.writeEnabled === "boolean") {
        setWriteEnabled(data.writeEnabled);
      }
      if (!res.ok) {
        setInspectError(data.error ?? "Unable to inspect Are.na target.");
        setInspectResult(null);
        return;
      }
      setInspectResult(data);
    } catch {
      setInspectError("Network error contacting /api/bridge/inspect.");
      setInspectResult(null);
    } finally {
      setInspectLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!initialUrlQuery) return;
    if (lastAutoQueriedRef.current === initialUrlQuery) return;
    lastAutoQueriedRef.current = initialUrlQuery;
    void runInspect(initialUrlQuery, 1);
  }, [initialUrlQuery, runInspect]);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runInspect(inputQuery, 1);
  };

  const handleJobQueued = (job: BridgeJobStatus) => {
    setRedisOfflineNotice(null);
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
    setSyncError(null);

    try {
      const res = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput: channel.slug,
          syncMode,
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
        setSyncError(data.error ?? "Unable to enqueue channel mirror job.");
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
      setSyncError("Network error while enqueuing channel sync.");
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

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-[1440px] space-y-8 px-4 py-8 sm:px-6">
        {/* Header & Paste Bar */}
        <section className="space-y-5 border-b border-arena-border pb-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
                <ArenaIcon name="ArenaLogo" size={13} />
                <span>Are.na API v3 Bridge</span>
                <span aria-hidden="true">·</span>
                <span>
                  {arenaConnection?.connected
                    ? `Connected as @${arenaConnection.arenaUsername || "are.na"} (${
                        arenaConnection.scope === "write"
                          ? "read + write"
                          : "read-only"
                      })`
                    : writeEnabled
                      ? "Personal token configured (read + write)"
                      : "Guest read mode (public channels & blocks)"}
                </span>
                <span aria-hidden="true">·</span>
                <Link
                  href="/setup?step=2"
                  className="text-arena-fg-secondary underline underline-offset-2 hover:text-arena-fg"
                >
                  {arenaConnection?.connected
                    ? "Manage Are.na"
                    : "Connect Are.na"}
                </Link>
              </div>
              <h1 className="text-balance text-2xl font-medium tracking-tight text-arena-fg">
                Inspect, Mirror &amp; Connect from Are.na
              </h1>
              <p className="max-w-2xl text-sm text-arena-fg-secondary">
                Paste any Are.na channel URL, block URL, channel slug, or
                numeric ID. Connected blocks mirror images and attachments into
                local <span className="arena-mono-axis">/data/media</span>{" "}
                storage so boards remain intact offline.
              </p>
            </div>

            {writeEnabled && (
              <button
                type="button"
                onClick={() => void handleOpenPushDrawer()}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {pushDrawerOpen
                    ? "Close Push Panel"
                    : "Push Local Block to Are.na"}
                </span>
              </button>
            )}
          </div>

          <form
            onSubmit={handleFormSubmit}
            className="flex flex-col gap-2.5 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-arena-fg-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={inputQuery}
                onChange={(e) => setInputQuery(e.target.value)}
                placeholder="Paste are.na/user/slug, are.na/block/12345, channel slug, or numeric ID..."
                aria-label="Are.na URL, channel slug, or block ID"
                className="w-full rounded-[3px] border border-arena-border bg-arena-surface py-2.5 pr-4 pl-10 text-sm text-arena-fg placeholder:text-arena-fg-subtle transition-colors focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={inspectLoading || !inputQuery.trim()}
              className="inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-5 py-2.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>{inspectLoading ? "Inspecting..." : "Inspect"}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </form>

          {/* Quick public examples */}
          <div className="flex flex-wrap items-center gap-3 text-xs text-arena-fg-muted">
            <span>Try:</span>
            {[
              { label: "arena-influences", value: "arena-influences" },
              {
                label: "are.na/charles-broskoski/arena-influences",
                value: "https://www.are.na/charles-broskoski/arena-influences",
              },
            ].map((sample) => (
              <button
                key={sample.value}
                type="button"
                onClick={() => void runInspect(sample.value, 1)}
                className="arena-mono-axis cursor-pointer underline underline-offset-2 hover:text-arena-fg"
              >
                {sample.label}
              </button>
            ))}
          </div>

          {/* Push Local Block Drawer (when server personal access token is configured) */}
          {writeEnabled && pushDrawerOpen && (
            <div className="rounded-[3px] border border-arena-border bg-arena-surface p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-arena-fg">
                  Push a Local Block to Are.na
                </h2>
                <span className="text-xs text-arena-fg-muted">
                  Queued via BullMQ push-to-arena worker
                </span>
              </div>

              {localBlocksError ? (
                <p className="text-xs text-arena-private-fg">
                  {localBlocksError}
                </p>
              ) : localBlocks.length === 0 ? (
                <p className="text-xs text-arena-fg-muted">
                  No local blocks found in PostgreSQL yet. Create a block in a
                  local channel first.
                </p>
              ) : (
                <form
                  onSubmit={handlePushLocalBlock}
                  className="grid gap-3 md:grid-cols-[1fr_1fr_auto]"
                >
                  <select
                    value={selectedLocalBlockId}
                    onChange={(e) => setSelectedLocalBlockId(e.target.value)}
                    aria-label="Choose local block to push"
                    className="rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                  >
                    {localBlocks.map((blk) => (
                      <option key={blk.id} value={blk.id}>
                        [{blk.type}] {blk.title || blk.sourceUrl || blk.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={pushTargetChannel}
                    onChange={(e) => setPushTargetChannel(e.target.value)}
                    placeholder="Destination Are.na channel URL, slug, or ID..."
                    aria-label="Destination Are.na channel"
                    className="rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={
                      pushingBlock ||
                      !selectedLocalBlockId ||
                      !pushTargetChannel.trim()
                    }
                    className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {pushingBlock ? "Queuing..." : "Push to Are.na"}
                  </button>
                </form>
              )}

              {pushError && (
                <p className="mt-2.5 text-xs text-arena-private-fg">
                  {pushError}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Sync & Mirroring Queue Status */}
        {(jobs.length > 0 || redisOfflineNotice) && (
          <section className="space-y-3 rounded-[3px] border border-arena-border bg-arena-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
                <span>Bridge Worker Queue</span>
                {jobs.length > 0 && (
                  <span className="arena-mono-axis text-arena-fg-muted">
                    ({jobs.length})
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void fetchJobs()}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-arena-fg-muted hover:text-arena-fg"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>Refresh</span>
              </button>
            </div>

            {redisOfflineNotice && (
              <p className="text-xs text-arena-fg-secondary">
                {redisOfflineNotice}
              </p>
            )}

            {jobs.length > 0 && (
              <ul className="divide-y divide-arena-border border-t border-arena-border">
                {jobs.slice(0, 6).map((job) => {
                  const syncedSlug =
                    job.name === "sync-channel" &&
                    typeof job.result?.localChannelSlug === "string"
                      ? job.result.localChannelSlug
                      : null;
                  const syncedOwner =
                    job.name === "sync-channel" &&
                    typeof job.result?.ownerUsername === "string"
                      ? job.result.ownerUsername
                      : "local";
                  const pushedUrl =
                    job.name === "push-to-arena" &&
                    typeof job.result?.arenaSourceUrl === "string" &&
                    isSafeHttpUrl(job.result.arenaSourceUrl)
                      ? job.result.arenaSourceUrl
                      : null;
                  const percent =
                    typeof job.progress === "object"
                      ? job.progress.percent
                      : typeof job.progress === "number"
                        ? job.progress
                        : 0;

                  return (
                    <li
                      key={job.jobId}
                      className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="arena-mono-axis text-arena-fg-muted">
                            {job.name}
                          </span>
                          <span aria-hidden="true" className="text-arena-fg-subtle">
                            ·
                          </span>
                          <span className="truncate font-medium text-arena-fg">
                            {formatJobSummary(job)}
                          </span>
                        </div>
                        {job.state === "active" && percent > 0 && (
                          <div className="mt-1 h-1 w-48 overflow-hidden bg-arena-border">
                            <div
                              className="h-full bg-arena-fg transition-all"
                              style={{ width: `${Math.min(100, percent)}%` }}
                            />
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        {syncedSlug && job.state === "completed" && (
                          <Link
                            href={`/${syncedOwner}/${syncedSlug}`}
                            className="font-medium text-arena-open-fg underline underline-offset-2"
                          >
                            Open local channel →
                          </Link>
                        )}
                        {pushedUrl && job.state === "completed" && (
                          <a
                            href={pushedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-arena-fg underline underline-offset-2"
                          >
                            ↗ View on Are.na
                          </a>
                        )}
                        <span
                          className={cn(
                            "arena-mono-axis capitalize",
                            job.state === "completed" && "text-arena-open-fg",
                            job.state === "failed" && "text-arena-private-fg",
                            job.state !== "completed" &&
                              job.state !== "failed" &&
                              "text-arena-fg-muted"
                          )}
                        >
                          {job.state}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {/* Inspect Error */}
        {inspectError && (
          <div className="rounded-[3px] border border-arena-private-border bg-arena-private-bg p-4 text-xs text-arena-private-fg">
            {inspectError}
          </div>
        )}

        {/* Graceful Notice (e.g. HTTP 403 on /v3/search) */}
        {inspectResult?.notice && (
          <div className="rounded-[3px] border border-arena-border bg-arena-surface p-4 text-xs leading-relaxed text-arena-fg-secondary">
            {inspectResult.notice}
          </div>
        )}

        {/* Inspected Channel Header & Mirror Entire Channel Control */}
        {inspectResult?.channel && (
          <section className="space-y-4 border-b border-arena-border pb-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                  <span>{inspectResult.channel.ownerName}</span>
                  <span aria-hidden="true">/</span>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 capitalize",
                      VISIBILITY_TEXT[inspectResult.channel.visibility]
                    )}
                  >
                    <ArenaIcon
                      name={VISIBILITY_ICON[inspectResult.channel.visibility]}
                      size={12}
                    />
                    <span>{inspectResult.channel.visibility}</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="arena-mono-axis">
                    {inspectResult.channel.blockCount} blocks
                  </span>
                  <span aria-hidden="true">·</span>
                  <a
                    href={inspectResult.channel.arenaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-arena-fg hover:underline"
                  >
                    ↗ Are.na
                  </a>
                </div>

                <h2
                  className={cn(
                    "arena-wrap-anywhere text-xl font-medium tracking-tight",
                    VISIBILITY_TEXT[inspectResult.channel.visibility]
                  )}
                >
                  {inspectResult.channel.title}
                </h2>

                {inspectResult.channel.descriptionMd && (
                  <div className="min-w-0 max-w-2xl">
                    <MarkdownProse
                      content={inspectResult.channel.descriptionMd}
                      compact
                    />
                  </div>
                )}
              </div>

              <div className="flex flex-col items-end gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Channel sync mode"
                    className="inline-flex rounded-[3px] border border-arena-border bg-arena-bg text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => setSyncMode("pull_mirror")}
                      className={cn(
                        "cursor-pointer px-2.5 py-1.5 transition-colors",
                        syncMode === "pull_mirror"
                          ? "bg-arena-fg font-medium text-arena-bg"
                          : "text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      Pull mirror
                    </button>
                    <button
                      type="button"
                      disabled={!writeEnabled}
                      title={
                        writeEnabled
                          ? "Enable bidirectional sync mode"
                          : "Requires a server-side Are.na personal access token"
                      }
                      onClick={() => setSyncMode("bidirectional")}
                      className={cn(
                        "cursor-pointer border-l border-arena-border px-2.5 py-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                        syncMode === "bidirectional"
                          ? "bg-arena-fg font-medium text-arena-bg"
                          : "text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      Bidirectional
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={syncingChannel}
                    onClick={() =>
                      void handleMirrorEntireChannel(inspectResult.channel!)
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {syncingChannel ? "Queuing sync..." : "Mirror Entire Channel"}
                    </span>
                  </button>
                </div>

                {syncError && (
                  <p className="text-xs text-arena-private-fg">{syncError}</p>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Inspected Are.na User Profile Header (with cleanly wrapped bio) */}
        {inspectResult?.user && (
          <section className="space-y-4 border-b border-arena-border pb-6">
            <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
              <div className="flex min-w-0 flex-1 items-start gap-4">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-sm font-medium text-arena-fg-muted">
                  {inspectResult.user.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={inspectResult.user.avatarUrl}
                      alt={inspectResult.user.name}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    inspectResult.user.initials
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                    <span className="arena-mono-axis">
                      @{inspectResult.user.slug}
                    </span>
                    {inspectResult.user.tier && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">
                          {inspectResult.user.tier}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="arena-mono-axis">
                      {inspectResult.user.channelCount} channels ·{" "}
                      {inspectResult.user.followerCount} followers ·{" "}
                      {inspectResult.user.followingCount} following
                    </span>
                  </div>

                  <h2 className="arena-wrap-anywhere text-xl font-medium tracking-tight text-arena-fg">
                    {inspectResult.user.name}
                  </h2>

                  {inspectResult.user.bioMd && (
                    <div className="min-w-0 max-w-2xl whitespace-pre-wrap">
                      <MarkdownProse
                        content={inspectResult.user.bioMd}
                        compact
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Link
                  href={`/${encodeURIComponent(inspectResult.user.slug)}/following`}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                >
                  <span>Following</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
                <a
                  href={inspectResult.user.arenaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
                >
                  <span>↗ Are.na</span>
                </a>
              </div>
            </div>
          </section>
        )}

        {/* Matching Are.na Users from Search */}
        {inspectResult?.users && inspectResult.users.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-xs font-medium text-arena-fg-muted">
              Users ({inspectResult.users.length})
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {inspectResult.users.map((u) => (
                <article
                  key={u.arenaUserId}
                  className="flex min-w-0 flex-col justify-between rounded-[3px] border border-arena-border bg-arena-bg p-4"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
                        {u.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={u.avatarUrl}
                            alt={u.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          u.initials
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => void runInspect(`@${u.slug}`, 1)}
                          className="block max-w-full cursor-pointer truncate text-left text-sm font-medium text-arena-fg hover:underline"
                        >
                          {u.name}
                        </button>
                        <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                          @{u.slug}
                        </p>
                      </div>
                    </div>
                    {u.bioPlain && (
                      <p className="arena-wrap-anywhere line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-arena-fg-secondary">
                        {u.bioPlain}
                      </p>
                    )}
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-arena-border pt-2.5 text-xs text-arena-fg-muted">
                    <span className="arena-mono-axis">
                      {u.channelCount} ch · {u.followerCount} followers
                    </span>
                    <button
                      type="button"
                      onClick={() => void runInspect(`@${u.slug}`, 1)}
                      className="shrink-0 cursor-pointer font-medium text-arena-fg hover:underline"
                    >
                      Inspect →
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Single-Block Remote Connections Context */}
        {inspectResult?.kind === "block" &&
          inspectResult.remoteConnections &&
          inspectResult.remoteConnections.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-xs font-medium text-arena-fg-muted">
                Also on Are.na ({inspectResult.remoteConnections.length})
              </h2>
              <div className="flex flex-wrap gap-2">
                {inspectResult.remoteConnections.map((ref) => (
                  <button
                    key={ref.id}
                    type="button"
                    onClick={() => void runInspect(ref.slug, 1)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs text-arena-fg transition-colors hover:border-arena-border-strong"
                  >
                    <span>{ref.title}</span>
                    <ArrowRight className="h-3 w-3 text-arena-fg-muted" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
          )}

        {/* Remote Channels (from search or nested channel contents) */}
        {inspectResult && inspectResult.channels.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-xs font-medium text-arena-fg-muted">
              Channels ({inspectResult.channels.length})
            </h2>
            <div className="arena-block-grid">
              {inspectResult.channels.map((ch) => (
                <button
                  key={ch.arenaChannelId}
                  type="button"
                  onClick={() => void runInspect(ch.slug, 1)}
                  className={cn(
                    "arena-block-cell flex cursor-pointer flex-col justify-between p-5 text-left transition-opacity hover:opacity-90",
                    VISIBILITY_SURFACE[ch.visibility]
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-xs opacity-80">
                    <span className="inline-flex items-center gap-1.5 capitalize">
                      <ArenaIcon
                        name={VISIBILITY_ICON[ch.visibility]}
                        size={12}
                      />
                      <span>{ch.visibility}</span>
                    </span>
                    <span className="arena-mono-axis">
                      {ch.blockCount} blocks
                    </span>
                  </div>
                  <div className="space-y-1">
                    <p className="line-clamp-3 text-base font-medium leading-snug">
                      {ch.title}
                    </p>
                    <span className="inline-flex items-center gap-1 text-xs opacity-80">
                      <span>Inspect channel</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </div>
                  <p className="truncate text-[11px] opacity-75">
                    {ch.ownerName}
                  </p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Live 1:1 Remote Block Preview Grid */}
        {inspectResult && inspectResult.blocks.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium text-arena-fg-muted">
                Blocks ({inspectResult.blocks.length}
                {inspectResult.meta &&
                inspectResult.meta.totalCount > inspectResult.blocks.length
                  ? ` of ${inspectResult.meta.totalCount}`
                  : ""}
                )
              </h2>

              {inspectResult.meta &&
                (page > 1 || inspectResult.meta.hasMorePages) && (
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      disabled={page <= 1 || inspectLoading}
                      onClick={() => void runInspect(activeQuery, page - 1)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-[3px] border border-arena-border px-2.5 py-1 text-arena-fg disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                      <span>Prev</span>
                    </button>
                    <span className="arena-mono-axis text-arena-fg-muted">
                      Page {page}
                    </span>
                    <button
                      type="button"
                      disabled={
                        !inspectResult.meta.hasMorePages || inspectLoading
                      }
                      onClick={() => void runInspect(activeQuery, page + 1)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-[3px] border border-arena-border px-2.5 py-1 text-arena-fg disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <span>Next</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                )}
            </div>

            <div className="arena-block-grid">
              {inspectResult.blocks.map((block) => (
                <RemoteBlockTile
                  key={block.arenaBlockId}
                  block={block}
                  onJobQueued={handleJobQueued}
                />
              ))}
            </div>
          </section>
        )}

        {/* Empty Initial State */}
        {!inspectResult && !inspectLoading && !inspectError && (
          <section className="grid gap-6 border border-arena-border bg-arena-surface p-6 md:grid-cols-3">
            <div className="space-y-1.5">
              <h2 className="text-xs font-medium text-arena-fg">
                1. Live Inspect
              </h2>
              <p className="text-xs leading-relaxed text-arena-fg-secondary">
                Paste a full Are.na channel URL, block URL, channel slug, or
                numeric ID to browse live via the server-side Are.na API v3
                bridge.
              </p>
            </div>
            <div className="space-y-1.5">
              <h2 className="text-xs font-medium text-arena-fg">
                2. Zero-Link-Rot Mirroring
              </h2>
              <p className="text-xs leading-relaxed text-arena-fg-secondary">
                Connect any remote block or mirror an entire channel. The BullMQ
                worker downloads media into{" "}
                <span className="arena-mono-axis">/data/media</span> with
                SHA-256 deduplication and WebP thumbnails.
              </p>
            </div>
            <div className="space-y-1.5">
              <h2 className="text-xs font-medium text-arena-fg">
                3. Optional Push Back
              </h2>
              <p className="text-xs leading-relaxed text-arena-fg-secondary">
                Configure a server-side Are.na personal access token to access
                private channels, toggle bidirectional sync, and push local
                blocks back to Are.na.
              </p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
