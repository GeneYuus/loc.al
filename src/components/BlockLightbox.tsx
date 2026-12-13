"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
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
import { MarkdownProse } from "@/components/MarkdownProse";
import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockDetail,
  BridgeJobStatus,
  ChannelSummary,
  DiscoveryFeedItem,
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

const ALLOWED_EMBED_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "www.youtube-nocookie.com",
  "player.vimeo.com",
  "w.soundcloud.com",
]);

function extractSafeIframeProps(
  embedHtml: string | null
): { src: string; title: string } | null {
  if (!embedHtml) return null;
  const srcMatch = embedHtml.match(/\bsrc\s*=\s*"([^"]+)"/i);
  if (!srcMatch) return null;
  const rawSrc = srcMatch[1].replace(/&amp;/g, "&");
  try {
    const parsed = new URL(rawSrc);
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_EMBED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const titleMatch = embedHtml.match(/\btitle\s*=\s*"([^"]+)"/i);
    return {
      src: parsed.toString(),
      title: titleMatch ? titleMatch[1] : "Embedded media",
    };
  } catch {
    return null;
  }
}

function formatCompactDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export interface BlockLightboxProps {
  /** Local vault block UUID (omit when inspecting an ephemeral Discovery item). */
  blockId?: string | null;
  /** Optional ephemeral Discovery item to inspect in the exact same full-viewport Are.na modal. */
  discoveryItem?: DiscoveryFeedItem | null;
  mode?: "modal" | "page";
  onClose?: () => void;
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
  onPrev,
  onNext,
  onBlockChanged,
  onBlockDeleted,
  onDiscoveryPromoted,
}: BlockLightboxProps) {
  const { authenticated, promptSignIn } = useAuth();
  const isEphemeralDiscovery = Boolean(!blockId && discoveryItem);

  const [block, setBlock] = useState<BlockDetail | null>(null);
  const [loadedBlockId, setLoadedBlockId] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const loading = !isEphemeralDiscovery && Boolean(blockId) && loadedBlockId !== blockId && !error;

  const [title, setTitle] = useState("");
  const [descriptionMd, setDescriptionMd] = useState("");
  const [contentMd, setContentMd] = useState("");
  const [altText, setAltText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [editingMeta, setEditingMeta] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaSavedNotice, setMetaSavedNotice] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const [commentBody, setCommentBody] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Ephemeral discovery connect state
  const [discChannels, setDiscChannels] = useState<ChannelSummary[]>([]);
  const [discSelectedIds, setDiscSelectedIds] = useState<string[]>([]);
  const [discQuery, setDiscQuery] = useState("");
  const [discConnecting, setDiscConnecting] = useState(false);
  const [discConnectMsg, setDiscConnectMsg] = useState<string | null>(null);
  const [discConnectErr, setDiscConnectErr] = useState<string | null>(null);

  const [bridgeWriteEnabled, setBridgeWriteEnabled] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [pushTargetChannel, setPushTargetChannel] = useState("");
  const [pushSubmitting, setPushSubmitting] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushJob, setPushJob] = useState<BridgeJobStatus | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [shieldBusy, setShieldBusy] = useState(false);

  const loadBlock = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  // Lock background scroll while full-viewport modal is mounted
  useEffect(() => {
    if (mode !== "modal") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mode]);

  const activeItemKey = `${blockId ?? ""}|${discoveryItem?.id ?? ""}`;
  const [prevItemKey, setPrevItemKey] = useState(activeItemKey);
  if (prevItemKey !== activeItemKey) {
    setPrevItemKey(activeItemKey);
    setConnectOpen(false);
    setConfirmDelete(false);
    setEditingMeta(false);
    setDiscConnectMsg(null);
    setDiscConnectErr(null);
    setDiscSelectedIds([]);
    setDiscQuery("");
  }

  useEffect(() => {
    if (isEphemeralDiscovery) return;
    let cancelled = false;
    fetch("/api/bridge/inspect", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { writeEnabled?: boolean } | null) => {
        if (!cancelled && data && typeof data.writeEnabled === "boolean") {
          setBridgeWriteEnabled(data.writeEnabled);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isEphemeralDiscovery]);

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

  useEffect(() => {
    if (
      !pushJob ||
      (pushJob.state !== "waiting" &&
        pushJob.state !== "active" &&
        pushJob.state !== "delayed")
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      fetch(`/api/bridge/sync?jobId=${encodeURIComponent(pushJob.jobId)}`, {
        cache: "no-store",
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { job?: BridgeJobStatus } | null) => {
          if (!data?.job) return;
          setPushJob(data.job);
          if (data.job.state === "completed") {
            loadBlock();
            onBlockChanged?.();
          }
        })
        .catch(() => undefined);
    }, 2000);

    return () => window.clearInterval(timer);
  }, [pushJob, loadBlock, onBlockChanged]);

  useEffect(() => {
    if (isEphemeralDiscovery || !blockId) return;
    let cancelled = false;

    fetch(`/api/blocks/${encodeURIComponent(blockId)}`, {
      cache: "no-store",
    })
      .then(async (response) => {
        const payload = (await response.json()) as {
          block?: BlockDetail;
          error?: string;
        };
        if (cancelled) return;
        if (!response.ok || !payload.block) {
          setError(payload.error ?? "Block not found.");
          setBlock(null);
          return;
        }
        setError(null);
        setBlock(payload.block);
        setTitle(payload.block.title ?? "");
        setDescriptionMd(payload.block.descriptionMd ?? "");
        setContentMd(payload.block.contentMd ?? "");
        setAltText(payload.block.altText ?? "");
        setSourceUrl(payload.block.sourceUrl ?? "");
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to load block details.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedBlockId(blockId);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [blockId, isEphemeralDiscovery, reloadTick]);

  useEffect(() => {
    if (mode !== "modal") return;
    const onKeyDown = (e: KeyboardEvent) => {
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
        onPrev();
      } else if (!isTyping && e.key === "ArrowRight" && onNext) {
        onNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, connectOpen, onClose, onNext, onPrev]);

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!block) return;
    if (!authenticated) {
      promptSignIn("edit block metadata");
      return;
    }
    setSavingMeta(true);
    setError(null);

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
      const data = (await res.json()) as { block?: BlockDetail; error?: string };
      if (!res.ok || !data.block) {
        setError(data.error ?? "Failed to save changes.");
        return;
      }
      setBlock(data.block);
      setEditingMeta(false);
      setMetaSavedNotice(true);
      window.setTimeout(() => setMetaSavedNotice(false), 1800);
      onBlockChanged?.();
    } catch {
      setError("Network error while saving block.");
    } finally {
      setSavingMeta(false);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!block || !commentBody.trim()) return;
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
          blockId: block.id,
          bodyMd: commentBody.trim(),
        }),
      });
      if (res.status === 401) {
        promptSignIn("post a comment");
        return;
      }
      if (res.ok) {
        setCommentBody("");
        await loadBlock();
        onBlockChanged?.();
      }
    } finally {
      setPostingComment(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!authenticated) {
      promptSignIn("delete a comment");
      return;
    }
    const res = await fetch(
      `/api/comments?id=${encodeURIComponent(commentId)}`,
      { method: "DELETE" }
    );
    if (res.status === 401) {
      promptSignIn("delete a comment");
      return;
    }
    if (res.ok) {
      await loadBlock();
      onBlockChanged?.();
    }
  };

  const handleDisconnectBacklink = async (channelId: string) => {
    if (!block) return;
    if (!authenticated) {
      promptSignIn("disconnect this block from a channel");
      return;
    }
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
      await loadBlock();
      onBlockChanged?.();
    }
  };

  const handleDeleteBlock = async () => {
    if (!block) return;
    if (!authenticated) {
      promptSignIn("delete this block");
      return;
    }
    const res = await fetch(`/api/blocks/${encodeURIComponent(block.id)}`, {
      method: "DELETE",
    });
    if (res.status === 401) {
      promptSignIn("delete this block");
      return;
    }
    if (res.ok) {
      onBlockDeleted?.(block.id);
      onClose?.();
    }
  };

  const handlePushToArena = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!block || !pushTargetChannel.trim()) return;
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
      setPushJob(data.job);
      setPushTargetChannel("");
    } catch {
      setPushError("Network error while enqueuing push to Are.na.");
    } finally {
      setPushSubmitting(false);
    }
  };

  const handleToggleShield = async (nextShield: boolean) => {
    if (!block) return;
    if (!authenticated) {
      promptSignIn("update auto-prune shield");
      return;
    }
    setShieldBusy(true);
    setError(null);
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
        setError(data.error ?? "Unable to update shield.");
        return;
      }
      setBlock(data.block);
      onBlockChanged?.();
    } catch {
      setError("Network error while updating shield.");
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
      loadBlock();
      onBlockChanged?.();
    } catch {
      setRestoreError("Network error while restoring block.");
    } finally {
      setRestoreBusy(false);
    }
  };

  const handlePromoteDiscovery = async (channelIds: string[]) => {
    if (!discoveryItem?.discoveryItemId || channelIds.length === 0) return;
    if (!authenticated) {
      promptSignIn("connect this item to a channel");
      return;
    }
    setDiscConnecting(true);
    setDiscConnectErr(null);
    setDiscConnectMsg(null);
    try {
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
      onDiscoveryPromoted?.(data.blockId);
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
  const displayType = isEphemeralDiscovery ? discoveryItem!.type : block?.type ?? "Block";
  const displayTitle = isEphemeralDiscovery ? discoveryItem!.title : block?.title ?? null;
  const displayDescription = isEphemeralDiscovery
    ? discoveryItem!.descriptionMd
    : block?.descriptionMd ?? null;
  const displayContent = isEphemeralDiscovery
    ? discoveryItem!.contentMd
    : block?.contentMd ?? null;
  const displayAuthor = isEphemeralDiscovery
    ? discoveryItem!.authorName || discoveryItem!.authorSlug || "Are.na"
    : block?.authorFullName || block?.authorUsername || "local";
  const displayDate = isEphemeralDiscovery
    ? discoveryItem!.publishedAt
    : block?.createdAt ?? null;

  const originalMediaUrl = isEphemeralDiscovery
    ? toMediaUrl(discoveryItem!.thumbPath) ||
      (isSafeHttpUrl(discoveryItem!.remoteThumbUrl) ? discoveryItem!.remoteThumbUrl : null)
    : toMediaUrl(block?.localFilePath);

  const previewImageUrl = isEphemeralDiscovery
    ? originalMediaUrl
    : toMediaUrl(block?.localFilePath || block?.thumbFilePath);

  const rawSourceUrl = isEphemeralDiscovery
    ? discoveryItem!.sourceUrl
    : block?.sourceUrl;
  const safeSourceUrl = isSafeHttpUrl(rawSourceUrl) ? rawSourceUrl : null;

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

  const safeIframe = useMemo(
    () => extractSafeIframeProps(block?.embedHtml ?? null),
    [block?.embedHtml]
  );

  const filteredDiscChannels = useMemo(() => {
    const q = discQuery.trim().toLowerCase();
    if (!q) return discChannels;
    return discChannels.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q)
    );
  }, [discChannels, discQuery]);

  const innerLayout = (
    <div
      className={cn(
        "flex w-full flex-col bg-arena-bg md:flex-row",
        mode === "modal"
          ? "h-[100dvh] w-[100dvw] overflow-y-auto md:overflow-hidden"
          : "min-h-[calc(100vh-57px)]"
      )}
    >
      {/* Left / Center Stage: Borderless Are.na Gallery Canvas */}
      <div
        onTouchStart={(e) => {
          const touch = e.touches[0];
          if (touch) {
            touchStartRef.current = { x: touch.clientX, y: touch.clientY };
          }
        }}
        onTouchEnd={(e) => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (!start || mode !== "modal") return;
          const touch = e.changedTouches[0];
          if (!touch) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            if (dx > 0 && onPrev) onPrev();
            else if (dx < 0 && onNext) onNext();
          }
        }}
        className="relative flex min-h-[46dvh] flex-1 min-w-0 flex-col items-center justify-center bg-arena-surface/40 px-8 py-8 md:h-full md:min-h-0 md:overflow-y-auto md:px-14 md:py-10"
      >
        {/* Quiet Are.na Edge Navigation Arrows */}
        {mode === "modal" && onPrev && (
          <button
            type="button"
            onClick={onPrev}
            aria-label="Previous block"
            className="absolute top-1/2 left-2 z-10 -translate-y-1/2 cursor-pointer p-2 text-arena-fg-muted transition-colors hover:text-arena-fg md:left-3"
          >
            <ChevronLeft className="h-6 w-6 stroke-[1.5]" aria-hidden="true" />
          </button>
        )}

        {mode === "modal" && onNext && (
          <button
            type="button"
            onClick={onNext}
            aria-label="Next block"
            className="absolute top-1/2 right-2 z-10 -translate-y-1/2 cursor-pointer p-2 text-arena-fg-muted transition-colors hover:text-arena-fg md:right-3"
          >
            <ChevronRight className="h-6 w-6 stroke-[1.5]" aria-hidden="true" />
          </button>
        )}

        {loading ? (
          <p className="text-xs text-arena-fg-muted">Loading...</p>
        ) : !isEphemeralDiscovery && (error || !block) ? (
          <p className="text-sm text-arena-private-fg">
            {error ?? "Block not found."}
          </p>
        ) : (
          <div className="flex w-full max-w-4xl flex-col items-center justify-center gap-4">
            {/* IMAGE — completely borderless like Are.na */}
            {displayType === "Image" && previewImageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl}
                alt={block?.altText || displayTitle || "Image block"}
                referrerPolicy="no-referrer"
                className="max-h-[76dvh] w-auto max-w-full object-contain md:max-h-[calc(100dvh-6rem)]"
              />
            )}

            {/* TEXT — archival reading sheet */}
            {displayType === "Text" && (
              <div className="w-full max-w-[58ch] border border-arena-border bg-arena-bg px-7 py-8 sm:px-10 sm:py-10">
                <MarkdownProse content={displayContent || ""} />
              </div>
            )}

            {/* LINK */}
            {displayType === "Link" && (
              <div className="flex w-full max-w-2xl flex-col items-center gap-5">
                {previewImageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewImageUrl}
                    alt={block?.altText || displayTitle || "Link preview"}
                    referrerPolicy="no-referrer"
                    className="max-h-[58dvh] w-auto max-w-full object-contain"
                  />
                )}
                {displayContent && (
                  <div className="w-full max-w-[58ch]">
                    <MarkdownProse content={displayContent} />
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
            )}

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
                ) : previewImageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewImageUrl}
                    alt={block?.altText || displayTitle || "Media preview"}
                    referrerPolicy="no-referrer"
                    className="max-h-[72dvh] w-auto max-w-full object-contain"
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

            {/* ATTACHMENT */}
            {displayType === "Attachment" && (
              <div className="flex w-full max-w-3xl flex-col items-center gap-4">
                {originalMediaUrl && block?.mimeType === "application/pdf" ? (
                  <iframe
                    src={originalMediaUrl}
                    title={displayTitle || "PDF Attachment"}
                    className="h-[72dvh] w-full border border-arena-border bg-arena-bg"
                  />
                ) : originalMediaUrl && block?.mimeType === "video/mp4" ? (
                  <video
                    controls
                    src={originalMediaUrl}
                    className="max-h-[72dvh] w-full"
                  />
                ) : originalMediaUrl && block?.mimeType === "audio/mpeg" ? (
                  <div className="w-full max-w-md space-y-4 border border-arena-border bg-arena-bg p-8 text-center">
                    <FileText
                      className="mx-auto h-7 w-7 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <audio controls src={originalMediaUrl} className="w-full" />
                  </div>
                ) : (
                  <div className="flex w-full max-w-md flex-col items-center gap-3 border border-arena-border bg-arena-bg px-8 py-12 text-center">
                    <FileText
                      className="h-7 w-7 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-medium text-arena-fg">
                      {displayTitle || "Attachment"}
                    </p>
                    {block?.mimeType && (
                      <p className="arena-mono-axis text-xs text-arena-fg-muted">
                        {block.mimeType}
                      </p>
                    )}
                  </div>
                )}

                {originalMediaUrl && (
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
                href={`/${block.linkedChannel.ownerUsername}/${block.linkedChannel.slug}`}
                onClick={() => onClose?.()}
                className={cn(
                  "flex aspect-square w-full max-w-xs flex-col justify-between border p-8 transition-opacity hover:opacity-85",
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

            {/* Quiet file spec line */}
            {block && (block.width || block.fileSizeBytes) && (
              <p className="arena-mono-axis text-[11px] text-arena-fg-subtle">
                {[
                  block.width && block.height ? `${block.width} × ${block.height}` : null,
                  block.mimeType,
                  block.fileSizeBytes
                    ? `${(block.fileSizeBytes / 1024).toFixed(1)} KB`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Right Inspector Rail — Exact Are.na fixed-width sidebar from md: (768px+) */}
      <aside className="flex w-full shrink-0 flex-col border-t border-arena-border bg-arena-bg md:h-full md:w-[320px] md:overflow-y-auto md:border-t-0 md:border-l lg:w-[360px]">
        {/* Top Minimal Header Bar */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-arena-border px-5 py-3">
          <span className="text-xs text-arena-fg-muted">
            {isEphemeralDiscovery ? `${displayType} · Discovery` : displayType}
          </span>
          {mode === "modal" && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {(block || isEphemeralDiscovery) && (
          <div className="flex flex-1 flex-col">
            {/* Section 1: Title, Description & Unboxed Metadata */}
            <div className="space-y-3 px-5 py-5">
              {!editingMeta || isEphemeralDiscovery ? (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="arena-wrap-anywhere min-w-0 flex-1 text-[15px] leading-snug font-medium text-arena-fg">
                      {displayTitle || `Untitled ${displayType}`}
                    </h2>
                    {!isEphemeralDiscovery && block && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!authenticated) {
                            promptSignIn("edit block metadata");
                            return;
                          }
                          setEditingMeta(true);
                        }}
                        className="shrink-0 cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                      >
                        Edit
                      </button>
                    )}
                  </div>

                  {displayDescription && (
                    <MarkdownProse content={displayDescription} compact />
                  )}

                  {block?.altText && (
                    <p className="arena-wrap-anywhere text-xs text-arena-fg-muted">
                      {block.altText}
                    </p>
                  )}

                  {/* Unboxed quiet middot metadata line */}
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-arena-fg-muted">
                    <span>{displayAuthor}</span>
                    {displayDate && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{formatCompactDate(displayDate)}</span>
                      </>
                    )}
                    {safeSourceUrl && (
                      <>
                        <span aria-hidden="true">·</span>
                        <a
                          href={safeSourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                        >
                          Source ↗
                        </a>
                      </>
                    )}
                    {arenaProvenanceUrl && (
                      <>
                        <span aria-hidden="true">·</span>
                        <a
                          href={arenaProvenanceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                        >
                          Are.na ↗
                        </a>
                      </>
                    )}
                    {block?.syncState === "archived_local_only" && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-arena-fg-secondary">Archived locally</span>
                      </>
                    )}
                    {block?.protectFromPrune && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-arena-fg-secondary">Shielded</span>
                      </>
                    )}
                    {metaSavedNotice && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-arena-open-fg">Saved</span>
                      </>
                    )}
                  </div>

                  {block?.syncState === "archived_local_only" && (
                    <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                      {block.connections[0] && (
                        <button
                          type="button"
                          disabled={restoreBusy}
                          onClick={() =>
                            void handleRestoreArchived(
                              block.connections[0].connectionId
                            )
                          }
                          className="inline-flex cursor-pointer items-center gap-1 text-arena-fg underline underline-offset-2 hover:opacity-75 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>{restoreBusy ? "Restoring..." : "Restore to Are.na"}</span>
                        </button>
                      )}
                      {restoreMessage && (
                        <span className="text-arena-open-fg">{restoreMessage}</span>
                      )}
                      {restoreError && (
                        <span className="text-arena-private-fg">{restoreError}</span>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <form onSubmit={handleSaveMeta} className="space-y-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="lightbox-title"
                      className="block text-xs text-arena-fg-muted"
                    >
                      Title
                    </label>
                    <input
                      id="lightbox-title"
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      className="w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="lightbox-desc"
                      className="block text-xs text-arena-fg-muted"
                    >
                      Description
                    </label>
                    <textarea
                      id="lightbox-desc"
                      rows={3}
                      value={descriptionMd}
                      onChange={(e) => setDescriptionMd(e.target.value)}
                      className="w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>

                  {block?.type === "Text" && (
                    <div className="space-y-1">
                      <label
                        htmlFor="lightbox-content"
                        className="block text-xs text-arena-fg-muted"
                      >
                        Body (Markdown)
                      </label>
                      <textarea
                        id="lightbox-content"
                        rows={5}
                        value={contentMd}
                        onChange={(e) => setContentMd(e.target.value)}
                        className="arena-mono-axis w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                      />
                    </div>
                  )}

                  <div className="space-y-1">
                    <label
                      htmlFor="lightbox-alt"
                      className="block text-xs text-arena-fg-muted"
                    >
                      Alt text
                    </label>
                    <input
                      id="lightbox-alt"
                      type="text"
                      value={altText}
                      onChange={(e) => setAltText(e.target.value)}
                      className="w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="lightbox-source-url"
                      className="block text-xs text-arena-fg-muted"
                    >
                      Source URL
                    </label>
                    <input
                      id="lightbox-source-url"
                      type="url"
                      value={sourceUrl}
                      onChange={(e) => setSourceUrl(e.target.value)}
                      placeholder="https://..."
                      className="w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setEditingMeta(false)}
                      className="cursor-pointer px-2.5 py-1 text-xs text-arena-fg-muted hover:text-arena-fg"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingMeta}
                      className="cursor-pointer border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                    >
                      {savingMeta ? "Saving..." : "Save"}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Section 2: Iconic Full-Width Are.na Connect → Button */}
            <div className="relative border-t border-arena-border px-5 py-3.5">
              <button
                type="button"
                onClick={() => setConnectOpen((prev) => !prev)}
                className="flex w-full cursor-pointer items-center justify-between border border-arena-border-strong bg-arena-bg px-3.5 py-2 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
              >
                <span>{isEphemeralDiscovery ? "Connect to channel" : "Connect"}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {discConnectMsg && (
                <p className="mt-2 text-xs text-arena-open-fg">{discConnectMsg}</p>
              )}
              {discConnectErr && (
                <p className="mt-2 text-xs text-arena-private-fg">{discConnectErr}</p>
              )}

              {/* Local Block ConnectPopover anchored cleanly inside rail width */}
              {!isEphemeralDiscovery && block && connectOpen && (
                <div className="mt-2">
                  <ConnectPopover
                    blockId={block.id}
                    blockTitle={block.title}
                    open={connectOpen}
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
                <div className="mt-2 border border-arena-border bg-arena-bg">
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
                  <div className="max-h-48 overflow-y-auto py-1">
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

            {/* Section 3: Unboxed Connections Backlinks (Local Blocks) */}
            {!isEphemeralDiscovery && block && (
              <div className="border-t border-arena-border px-5 py-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="text-xs font-medium text-arena-fg-secondary">
                    Connections
                  </h3>
                  <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                    {block.connections.length}
                  </span>
                </div>

                {block.connections.length === 0 ? (
                  <p className="text-xs text-arena-fg-muted">No connections yet.</p>
                ) : (
                  <ul className="divide-y divide-arena-border/60">
                    {block.connections.map((conn) => (
                      <li
                        key={conn.connectionId}
                        className="group flex items-center justify-between gap-2 py-2 text-xs"
                      >
                        <Link
                          href={`/${conn.ownerUsername}/${conn.slug}`}
                          onClick={() => onClose?.()}
                          className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
                        >
                          <span className={VISIBILITY_TEXT[conn.visibility]}>
                            <ArenaIcon
                              name={VISIBILITY_ICON[conn.visibility]}
                              size={12}
                            />
                          </span>
                          <span
                            className={cn(
                              "truncate font-medium",
                              VISIBILITY_TEXT[conn.visibility]
                            )}
                          >
                            {conn.title}
                          </span>
                          <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
                            {conn.blockCount}
                          </span>
                        </Link>
                        <button
                          type="button"
                          onClick={() => void handleDisconnectBacklink(conn.channelId)}
                          title="Disconnect"
                          aria-label={`Disconnect from ${conn.title}`}
                          className="cursor-pointer text-arena-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:text-arena-private-fg"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Section 4: Also on Are.na (unboxed) */}
            {!isEphemeralDiscovery &&
              block?.remoteChannels &&
              block.remoteChannels.length > 0 && (
                <div className="border-t border-arena-border px-5 py-4">
                  <h3 className="mb-2 text-xs font-medium text-arena-fg-secondary">
                    Also on Are.na
                  </h3>
                  <ul className="divide-y divide-arena-border/60">
                    {block.remoteChannels.map((remote) => (
                      <li key={remote.id} className="py-1.5">
                        <a
                          href={remote.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-between gap-2 text-xs text-arena-fg-secondary hover:text-arena-fg hover:underline"
                        >
                          <span className="truncate">{remote.title}</span>
                          <ExternalLink className="h-3 w-3 shrink-0 text-arena-fg-subtle" aria-hidden="true" />
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            {/* Section 5: Comments (Local Blocks) */}
            {!isEphemeralDiscovery && block && (
              <div className="border-t border-arena-border px-5 py-4">
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="text-xs font-medium text-arena-fg-secondary">
                    Comments
                  </h3>
                  <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                    {block.comments.length}
                  </span>
                </div>

                {block.comments.length > 0 && (
                  <ul className="mb-3 space-y-3">
                    {block.comments.map((comment) => (
                      <li
                        key={comment.id}
                        className="group space-y-1 border-b border-arena-border/60 pb-2.5 last:border-b-0 last:pb-0"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
                          <span>
                            {comment.authorFullName || comment.authorUsername} ·{" "}
                            {formatCompactDate(comment.createdAt)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteComment(comment.id)}
                            aria-label="Delete comment"
                            className="cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 hover:text-arena-private-fg"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                        <MarkdownProse content={comment.bodyMd} compact />
                      </li>
                    ))}
                  </ul>
                )}

                <form onSubmit={handlePostComment} className="space-y-2">
                  <textarea
                    rows={2}
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    placeholder="Add a comment..."
                    aria-label="Add comment"
                    className="w-full resize-none border border-arena-border bg-arena-bg px-2.5 py-2 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                  />
                  {commentBody.trim().length > 0 && (
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={postingComment}
                        className="cursor-pointer border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                      >
                        {postingComment ? "Posting..." : "Post"}
                      </button>
                    </div>
                  )}
                </form>
              </div>
            )}

            {/* Quiet Push-to-Are.na drawer (only when toggled from footer) */}
            {!isEphemeralDiscovery && block && pushOpen && (
              <div className="border-t border-arena-border px-5 py-4">
                <form onSubmit={handlePushToArena} className="space-y-2">
                  <input
                    type="text"
                    value={pushTargetChannel}
                    onChange={(e) => setPushTargetChannel(e.target.value)}
                    placeholder="Are.na channel URL, slug, or ID..."
                    aria-label="Target Are.na channel"
                    className="w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPushOpen(false)}
                      className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={pushSubmitting || !pushTargetChannel.trim()}
                      className="cursor-pointer border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                    >
                      {pushSubmitting ? "Queuing..." : "Push"}
                    </button>
                  </div>
                </form>
                {pushError && (
                  <p className="mt-2 text-xs text-arena-private-fg">{pushError}</p>
                )}
                {pushJob && (
                  <p className="mt-2 text-xs text-arena-fg-muted">
                    Push job #{pushJob.jobId}: {pushJob.state}
                  </p>
                )}
              </div>
            )}

            {/* Quiet Single-Line Footer Utility Row */}
            {!isEphemeralDiscovery && block && (
              <div className="mt-auto border-t border-arena-border px-5 py-3">
                {!confirmDelete ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-arena-fg-muted">
                    <Link
                      href={`/block/${block.id}`}
                      onClick={() => onClose?.()}
                      className="hover:text-arena-fg hover:underline"
                    >
                      Permalink
                    </Link>

                    {block.type !== "Channel" && (
                      <button
                        type="button"
                        disabled={shieldBusy}
                        onClick={() => void handleToggleShield(!block.protectFromPrune)}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg",
                          block.protectFromPrune && "text-arena-fg"
                        )}
                      >
                        <Shield className="h-3 w-3" aria-hidden="true" />
                        <span>{block.protectFromPrune ? "Shielded" : "Shield"}</span>
                      </button>
                    )}

                    {bridgeWriteEnabled && block.type !== "Channel" && (
                      <button
                        type="button"
                        onClick={() => {
                          setPushOpen((prev) => !prev);
                          setPushError(null);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg"
                      >
                        <Upload className="h-3 w-3" aria-hidden="true" />
                        <span>Push</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        if (!authenticated) {
                          promptSignIn("delete this block");
                          return;
                        }
                        setConfirmDelete(true);
                      }}
                      className="ml-auto cursor-pointer hover:text-arena-private-fg"
                    >
                      Delete
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-arena-private-fg">Delete permanently?</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteBlock()}
                        className="cursor-pointer border border-arena-private-fg bg-arena-private-fg px-2.5 py-0.5 text-xs font-medium text-arena-bg"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );

  if (mode === "page") {
    return innerLayout;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Block inspector"
      className="fixed inset-0 z-50 h-[100dvh] w-[100dvw] bg-arena-bg"
    >
      {innerLayout}
    </div>
  );
}
