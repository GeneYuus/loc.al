"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { MarkdownProse } from "@/components/MarkdownProse";
import { buildCanonicalBlockId, buildUrlWithParams } from "@/lib/pagination";
import { safeReadJson } from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaGroupDetailResponse,
  ArenaGroupInviteSummary,
  BlockSummary,
  BridgeJobStatus,
  BridgeRemoteChannelPreview,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type GroupTab = "contents" | "members" | "invite";
type ContentFilter = "all" | "Channel" | "Block";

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

const VISIBILITY_BORDER: Record<ChannelVisibility, string> = {
  open: "border-arena-open-border",
  closed: "border-arena-closed-border",
  private: "border-arena-private-border",
};

const PAGE_SIZE = 36;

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

export interface GroupDetailWorkspaceProps {
  slug: string;
}

export function GroupDetailWorkspace({ slug }: GroupDetailWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, promptSignIn } = useAuth();

  const rawTab = searchParams.get("tab");
  const activeTab: GroupTab =
    rawTab === "members" || rawTab === "invite" ? rawTab : "contents";
  const rawType = searchParams.get("type");
  const contentFilter: ContentFilter =
    rawType === "Channel" || rawType === "Block" ? rawType : "all";

  const buildGroupHref = useCallback(
    (overrides: { tab?: GroupTab; type?: ContentFilter }) => {
      const nextTab = overrides.tab ?? activeTab;
      const nextType = overrides.type ?? contentFilter;
      return buildUrlWithParams(`/groups/${encodeURIComponent(slug)}`, {
        tab: nextTab !== "contents" ? nextTab : undefined,
        type:
          nextTab === "contents" && nextType !== "all" ? nextType : undefined,
      });
    },
    [activeTab, contentFilter, slug]
  );

  const navigateGroup = useCallback(
    (overrides: { tab?: GroupTab; type?: ContentFilter }) => {
      router.push(buildGroupHref(overrides), { scroll: false });
    },
    [buildGroupHref, router]
  );

  const [data, setData] = useState<ArenaGroupDetailResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedPage, setLoadedPage] = useState(1);
  const [hasMoreRemote, setHasMoreRemote] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [invite, setInvite] = useState<ArenaGroupInviteSummary | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);

  const [mirroringChannelSlug, setMirroringChannelSlug] = useState<
    string | null
  >(null);
  const connectTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [openConnectBlockId, setOpenConnectBlockId] = useState<number | null>(
    null
  );

  const requestKey = `${slug}|${contentFilter}|${reloadTick}`;
  const loading = loadedKey !== requestKey;

  const activeKeyRef = useRef(requestKey);
  const loadingMoreRef = useRef(false);
  const moreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeKeyRef.current = requestKey;
  }, [requestKey]);

  const buildApiParams = useCallback(
    (page: number) => {
      const params = new URLSearchParams({
        page: String(page),
        per: String(PAGE_SIZE),
      });
      if (contentFilter !== "all") {
        params.set("type", contentFilter);
      }
      return params;
    },
    [contentFilter]
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    moreControllerRef.current?.abort();
    moreControllerRef.current = null;
    loadingMoreRef.current = false;

    const currentKey = requestKey;
    const params = buildApiParams(1);

    fetch(`/api/arena/groups/${encodeURIComponent(slug)}?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        const json = await safeReadJson<
          ArenaGroupDetailResponse & {
            error?: string;
          }
        >(res);
        if (cancelled) return;
        if (!res.ok || !json?.group) {
          setError(json?.error ?? "Unable to load Are.na group.");
          setData(null);
          setHasMoreRemote(false);
          return;
        }
        setError(null);
        const detail = json as ArenaGroupDetailResponse;
        setData(detail);
        setInvite(detail.invite ?? null);
        setLoadedPage(1);
        const pageCount = detail.channels.length + detail.blocks.length;
        setHasMoreRemote(Boolean(detail.meta?.hasMorePages) && pageCount > 0);
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setError("Unable to reach Are.na group API.");
          setHasMoreRemote(false);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingMore(false);
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [buildApiParams, requestKey, slug]);

  const totalLoadedContents =
    (data?.channels.length ?? 0) + (data?.blocks.length ?? 0);
  const contentsBatch = useInfiniteScrollBatch(
    totalLoadedContents,
    PAGE_SIZE,
    requestKey,
    !loading && activeTab === "contents"
  );

  const loadNextPage = useCallback(async () => {
    if (loading || loadingMoreRef.current || !hasMoreRemote) return;
    const requestSnapshot = requestKey;
    const nextPage = loadedPage + 1;

    moreControllerRef.current?.abort();
    const controller = new AbortController();
    moreControllerRef.current = controller;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const params = buildApiParams(nextPage);
      const res = await fetch(
        `/api/arena/groups/${encodeURIComponent(slug)}?${params.toString()}`,
        {
          cache: "no-store",
          signal: controller.signal,
        }
      );
      const json = await safeReadJson<
        ArenaGroupDetailResponse & {
          error?: string;
        }
      >(res);
      if (controller.signal.aborted || activeKeyRef.current !== requestSnapshot) {
        return;
      }
      if (!res.ok || !json?.group) {
        setHasMoreRemote(false);
        return;
      }

      const incomingChannels = json.channels ?? [];
      const incomingBlocks = json.blocks ?? [];
      const incomingCount = incomingChannels.length + incomingBlocks.length;

      setData((prev) => {
        if (!prev) return json as ArenaGroupDetailResponse;
        return {
          ...prev,
          meta: json.meta ?? prev.meta,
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
      setLoadedPage(nextPage);
      setHasMoreRemote(Boolean(json.meta?.hasMorePages) && incomingCount > 0);
      if (incomingCount > 0) {
        contentsBatch.loadMore();
      }
    } catch {
      if (!controller.signal.aborted) {
        setHasMoreRemote(false);
      }
    } finally {
      if (activeKeyRef.current === requestSnapshot) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [
    buildApiParams,
    contentsBatch,
    hasMoreRemote,
    loadedPage,
    loading,
    requestKey,
    slug,
  ]);

  const handleLoadMoreContents = useCallback(() => {
    if (contentsBatch.hasMore) {
      contentsBatch.loadMore();
      return;
    }
    if (hasMoreRemote && !loadingMoreRef.current) {
      void loadNextPage();
    }
  }, [contentsBatch, hasMoreRemote, loadNextPage]);

  const handleMirrorChannel = async (channel: BridgeRemoteChannelPreview) => {
    if (!authenticated) {
      promptSignIn("mirror an Are.na channel locally");
      return;
    }
    setMirroringChannelSlug(channel.slug);
    setError(null);
    try {
      const res = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput: channel.slug,
          syncMode: "pull_mirror",
        }),
      });
      const json = await safeReadJson<{
        job?: BridgeJobStatus;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(json?.error ?? "Failed to queue channel mirror.");
        return;
      }
      setBanner(
        `Queued pull mirror for “${channel.title}”. Assets are being archived into /data/media.`
      );
    } catch {
      setError("Network error while queuing channel mirror.");
    } finally {
      setMirroringChannelSlug(null);
    }
  };

  const handleCopyInvite = async () => {
    if (!invite?.url) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 2000);
    } catch {
      setBanner(`Invite link: ${invite.url}`);
    }
  };

  const handleGenerateInvite = async () => {
    if (!authenticated) {
      promptSignIn("generate a group invite code");
      return;
    }
    setInviteBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/arena/groups/${encodeURIComponent(slug)}/invite`,
        { method: "POST" }
      );
      const json = await safeReadJson<{
        invite?: ArenaGroupInviteSummary;
        error?: string;
      }>(res);
      if (!res.ok || !json?.invite) {
        setError(json?.error ?? "Unable to generate a new invite code.");
        return;
      }
      setInvite(json.invite);
      setBanner("Generated a fresh Are.na group invite code.");
    } catch {
      setError("Network error while generating invite code.");
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRevokeInvite = async () => {
    if (!authenticated) {
      promptSignIn("revoke a group invite code");
      return;
    }
    setInviteBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/arena/groups/${encodeURIComponent(slug)}/invite`,
        { method: "DELETE" }
      );
      const json = await safeReadJson<{
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(json?.error ?? "Unable to revoke invite code.");
        return;
      }
      setInvite(null);
      setBanner("Revoked the active group invite code.");
    } catch {
      setError("Network error while revoking invite code.");
    } finally {
      setInviteBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">

      <main className="arena-page-shell">
        <div className="mb-5">
          <Link
            href="/groups"
            className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Groups</span>
          </Link>
        </div>

        {loading && !data ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading Are.na group...
          </p>
        ) : error && !data ? (
          <section className="mx-auto max-w-lg rounded-[3px] border border-arena-private-border bg-arena-private-bg p-6 text-sm text-arena-private-fg">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </section>
        ) : data ? (
          <>
            {/* Group Header */}
            <header className="border-b border-arena-border pb-6">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
                <div className="flex min-w-0 items-start gap-4">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-sm font-medium text-arena-fg-muted">
                    {data.group.avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={data.group.avatarUrl}
                        alt={data.group.name}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      data.group.initials
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                      <ArenaIcon name="Team" size={12} />
                      <span>Are.na Group</span>
                      <span>·</span>
                      <Link
                        href={`/${encodeURIComponent(data.group.ownerSlug)}`}
                        className="arena-mono-axis hover:text-arena-fg hover:underline"
                      >
                        @{data.group.ownerSlug}
                      </Link>
                    </div>

                    <h1 className="arena-wrap-anywhere text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
                      {data.group.name}
                    </h1>

                    <p className="arena-mono-axis text-[13px] text-arena-fg-muted">
                      {data.group.channelCount}{" "}
                      {data.group.channelCount === 1 ? "channel" : "channels"} ·{" "}
                      {data.group.memberCount}{" "}
                      {data.group.memberCount === 1 ? "member" : "members"}
                    </p>

                    {data.group.descriptionMd && (
                      <div className="max-w-2xl pt-2">
                        <MarkdownProse content={data.group.descriptionMd} />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <a
                    href={data.group.arenaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                  >
                    <span>Open on Are.na</span>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>

              {/* Group Tabs */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <div
                  role="tablist"
                  aria-label="Group sections"
                  className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-1"
                >
                  {(
                    [
                      {
                        id: "contents",
                        label: `Contents (${data.channels.length + data.blocks.length})`,
                      },
                      {
                        id: "members",
                        label: `Members (${data.members.length})`,
                      },
                      { id: "invite", label: "Invite Link" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      onClick={() => navigateGroup({ tab: tab.id })}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-[2px] px-3 text-[13px] font-medium transition-colors",
                        activeTab === tab.id
                          ? "border border-arena-border bg-arena-bg text-arena-fg"
                          : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {activeTab === "contents" && (
                  <div
                    role="group"
                    aria-label="Filter group contents"
                    className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-1"
                  >
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "Channel", label: "Channels" },
                        { id: "Block", label: "Blocks" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => navigateGroup({ type: opt.id })}
                        className={cn(
                          "inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-[2px] px-3 text-[13px] transition-colors",
                          contentFilter === opt.id
                            ? "border border-arena-border bg-arena-bg font-medium text-arena-fg"
                            : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </header>

            {banner && (
              <div className="mt-5 flex items-center justify-between gap-3 rounded-[3px] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
                <span className="arena-wrap-anywhere">{banner}</span>
                <Link
                  href="/bridge"
                  className="shrink-0 font-medium underline underline-offset-2"
                >
                  Bridge Jobs
                </Link>
              </div>
            )}

            {error && (
              <div className="mt-5 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-2.5 text-xs text-arena-private-fg">
                {error}
              </div>
            )}

            {/* TAB 1: CONTENTS */}
            {activeTab === "contents" && (
              <div className="space-y-10 pt-8">
                {data.channels.length === 0 && data.blocks.length === 0 ? (
                  <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center text-xs text-arena-fg-muted">
                    No group contents match this filter.
                  </div>
                ) : (
                  <>
                    {(() => {
                      const visibleChannels = data.channels.slice(
                        0,
                        contentsBatch.visibleCount
                      );
                      if (visibleChannels.length === 0) return null;
                      return (
                      <section aria-label="Group channels" className="space-y-4">
                        <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                          Channels ({data.channels.length})
                        </h2>
                        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                          {visibleChannels.map((ch) => (
                            <article
                              key={ch.arenaChannelId}
                              className={cn(
                                "flex min-w-0 flex-col justify-between rounded-[3px] border bg-arena-bg p-5",
                                VISIBILITY_BORDER[ch.visibility]
                              )}
                            >
                              <div className="min-w-0 space-y-2">
                                <div className="flex items-center justify-between gap-2 text-xs text-arena-fg-muted">
                                  <span
                                    className={cn(
                                      "inline-flex items-center gap-1.5 capitalize",
                                      VISIBILITY_TEXT[ch.visibility]
                                    )}
                                  >
                                    <ArenaIcon
                                      name={VISIBILITY_ICON[ch.visibility]}
                                      size={12}
                                    />
                                    <span>{ch.visibility}</span>
                                  </span>
                                  <span className="arena-mono-axis shrink-0">
                                    {ch.blockCount}{" "}
                                    {ch.blockCount === 1 ? "block" : "blocks"}
                                  </span>
                                </div>

                                <h3
                                  className={cn(
                                    "arena-wrap-anywhere text-base font-medium leading-snug",
                                    VISIBILITY_TEXT[ch.visibility]
                                  )}
                                >
                                  {ch.title}
                                </h3>

                                <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                                  @{ch.ownerSlug}/{ch.slug}
                                </p>

                                {ch.descriptionMd && (
                                  <p className="arena-wrap-anywhere line-clamp-2 text-xs text-arena-fg-muted">
                                    {ch.descriptionMd}
                                  </p>
                                )}
                              </div>

                              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-arena-border pt-3">
                                <button
                                  type="button"
                                  disabled={mirroringChannelSlug === ch.slug}
                                  onClick={() => void handleMirrorChannel(ch)}
                                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-2.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                                >
                                  <Download
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {mirroringChannelSlug === ch.slug
                                      ? "Queuing..."
                                      : "Mirror Locally"}
                                  </span>
                                </button>
                                <Link
                                  href={`/${encodeURIComponent(ch.ownerSlug || data.group.ownerSlug || "are.na")}/${encodeURIComponent(ch.slug)}`}
                                  className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                                >
                                  <span>Open channel</span>
                                </Link>
                              </div>
                            </article>
                          ))}
                        </div>
                      </section>
                      );
                    })()}

                    {(() => {
                      const remainingForBlocks = Math.max(
                        0,
                        contentsBatch.visibleCount - data.channels.length
                      );
                      const visibleBlocks = data.blocks.slice(
                        0,
                        remainingForBlocks
                      );
                      if (visibleBlocks.length === 0) return null;
                      return (
                      <section aria-label="Group blocks" className="space-y-4">
                        <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                          Blocks ({data.blocks.length})
                        </h2>
                        <div className="arena-block-grid">
                          {visibleBlocks.map((block) => {
                            const isConnectOpen =
                              openConnectBlockId === block.arenaBlockId;
                            const canonicalId =
                              buildCanonicalBlockId({
                                localBlockId: null,
                                arenaBlockId: block.arenaBlockId,
                              }) ?? `arena-${block.arenaBlockId}`;
                            const siblingIds = data.blocks.map(
                              (b) => `arena-${b.arenaBlockId}`
                            );
                            const openRemoteBlock = () => {
                              const seedBlock: BlockSummary = {
                                id: canonicalId,
                                authorId: `arena-remote-${block.authorSlug || "arena"}`,
                                type: block.type,
                                title: block.title,
                                descriptionMd: block.descriptionMd,
                                contentMd: block.contentMd,
                                sourceUrl: block.sourceUrl,
                                embedHtml: block.embedHtml,
                                localFilePath:
                                  block.previewImageUrl || block.thumbnailUrl,
                                thumbFilePath:
                                  block.thumbnailUrl || block.previewImageUrl,
                                mimeType: block.attachmentContentType,
                                fileSizeBytes: block.attachmentFileSize,
                                width: null,
                                height: null,
                                linkedChannelId: null,
                                linkedChannel: null,
                                altText: block.title,
                                origin: "arena_bridged",
                                arenaBlockId: block.arenaBlockId,
                                authorUsername: block.authorSlug || "are.na",
                                authorFullName: block.authorName,
                                ownership: "external_arena",
                                connectionCount: 0,
                                commentCount: 0,
                                createdAt:
                                  block.updatedAt || new Date().toISOString(),
                                updatedAt:
                                  block.updatedAt || new Date().toISOString(),
                              };
                              openBlockModal(
                                canonicalId,
                                siblingIds,
                                undefined,
                                seedBlock
                              );
                            };
                            return (
                              <article
                                key={block.arenaBlockId}
                                className="relative flex min-w-0 flex-col justify-between rounded-[3px] border border-arena-border bg-arena-bg p-3"
                              >
                                <button
                                  type="button"
                                  onClick={openRemoteBlock}
                                  className="aspect-square w-full cursor-pointer overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-left"
                                >
                                  {block.thumbnailUrl ||
                                  block.previewImageUrl ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      src={
                                        block.thumbnailUrl ||
                                        block.previewImageUrl ||
                                        ""
                                      }
                                      alt={block.title || block.type}
                                      referrerPolicy="no-referrer"
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-full w-full items-center justify-center p-3">
                                      <p className="arena-wrap-anywhere line-clamp-6 text-xs leading-relaxed text-arena-fg-secondary">
                                        {block.contentMd ||
                                          block.title ||
                                          block.type}
                                      </p>
                                    </div>
                                  )}
                                </button>

                                <div className="mt-3 flex min-w-0 items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={openRemoteBlock}
                                    className="min-w-0 cursor-pointer truncate text-left text-xs font-medium text-arena-fg hover:underline"
                                  >
                                    {block.title || `Untitled ${block.type}`}
                                  </button>
                                  <button
                                    type="button"
                                    data-connect-trigger="true"
                                    onClick={(e) => {
                                      connectTriggerRef.current = e.currentTarget;
                                      setOpenConnectBlockId(
                                        isConnectOpen
                                          ? null
                                          : block.arenaBlockId
                                      );
                                    }}
                                    className="shrink-0 cursor-pointer rounded-[2px] border border-arena-border bg-arena-surface px-2 py-1 text-[11px] font-medium text-arena-fg hover:border-arena-border-strong"
                                  >
                                    Connect &rarr;
                                  </button>
                                </div>

                                {isConnectOpen && (
                                  <BridgeConnectPopover
                                    arenaBlockId={block.arenaBlockId}
                                    blockTitle={block.title}
                                    open={isConnectOpen}
                                    triggerRef={connectTriggerRef}
                                    align="end"
                                    onClose={() =>
                                      setOpenConnectBlockId(null)
                                    }
                                    onJobQueued={(job) =>
                                      setBanner(
                                        `Queued “${job.name}” to mirror and connect locally.`
                                      )
                                    }
                                  />
                                )}
                              </article>
                            );
                          })}
                        </div>
                      </section>
                      );
                    })()}

                    {(contentsBatch.hasMore || hasMoreRemote) && (
                      <InfiniteScrollSentinel
                        onIntersect={handleLoadMoreContents}
                        disabled={loading || loadingMore}
                        triggerKey={`${contentsBatch.visibleCount}|${totalLoadedContents}|${loadedPage}`}
                      />
                    )}

                    {loadingMore && (
                      <p className="py-4 text-center text-xs text-arena-fg-muted">
                        Loading more…
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 2: MEMBERS */}
            {activeTab === "members" && (
              <section aria-label="Group members" className="pt-8">
                {data.members.length === 0 ? (
                  <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center text-xs text-arena-fg-muted">
                    No members returned for this group.
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {data.members.map((member) => (
                      <div
                        key={member.id}
                        className="flex min-w-0 items-center justify-between gap-3 rounded-[3px] border border-arena-border bg-arena-bg p-4"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
                            {member.avatarUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={member.avatarUrl}
                                alt={member.name}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              member.initials
                            )}
                          </div>
                          <div className="min-w-0">
                            <Link
                              href={`/${encodeURIComponent(member.slug)}`}
                              className="block truncate text-sm font-medium text-arena-fg hover:underline"
                            >
                              {member.name}
                            </Link>
                            <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                              @{member.slug}
                            </p>
                          </div>
                        </div>

                        <span className="arena-mono-axis shrink-0 text-[11px] capitalize text-arena-fg-muted">
                          {member.role}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* TAB 3: INVITE LINK (Copy link, Generate new code, Revoke code) */}
            {activeTab === "invite" && (
              <section
                aria-label="Group invite link management"
                className="max-w-2xl space-y-5 pt-8"
              >
                <div className="rounded-[3px] border border-arena-border bg-arena-surface/60 p-5 sm:p-6">
                  <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
                    <KeyRound
                      className="h-3.5 w-3.5 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <span>Are.na Group Invite Link</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-arena-fg-muted">
                    Share this invite link to add collaborators to{" "}
                    <span className="font-medium text-arena-fg">
                      {data.group.name}
                    </span>
                    . Generating a new code or revoking immediately invalidates
                    the previous code on Are.na.
                  </p>

                  {invite ? (
                    <div className="mt-4 space-y-3">
                      <div className="rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-2.5">
                        <p className="text-[10px] uppercase tracking-wider text-arena-fg-subtle">
                          Active Invite URL
                        </p>
                        <p className="arena-mono-axis arena-wrap-anywhere mt-1 text-xs text-arena-fg">
                          {invite.url}
                        </p>
                        <p className="arena-mono-axis mt-1.5 text-[11px] text-arena-fg-muted">
                          Code: {invite.code}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyInvite()}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          {inviteCopied ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {inviteCopied ? "Copied link" : "Copy link"}
                          </span>
                        </button>

                        {data.writeEnabled && (
                          <>
                            <button
                              type="button"
                              disabled={inviteBusy}
                              onClick={() => void handleGenerateInvite()}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                            >
                              <RefreshCw
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>Generate new code</span>
                            </button>

                            <button
                              type="button"
                              disabled={inviteBusy}
                              onClick={() => void handleRevokeInvite()}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3 py-1.5 text-xs font-medium text-arena-private-fg transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <Trash2
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>Revoke code</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 space-y-3 rounded-[3px] border border-arena-border bg-arena-bg p-4">
                      <div className="flex items-center gap-2 text-xs text-arena-fg-secondary">
                        <Users
                          className="h-3.5 w-3.5 text-arena-fg-muted"
                          aria-hidden="true"
                        />
                        <span>
                          No active invite code visible for this group.
                        </span>
                      </div>

                      {data.writeEnabled ? (
                        <button
                          type="button"
                          disabled={inviteBusy}
                          onClick={() => void handleGenerateInvite()}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          <RefreshCw
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          <span>
                            {inviteBusy
                              ? "Generating..."
                              : "Generate new code"}
                          </span>
                        </button>
                      ) : (
                        <p className="text-[11px] text-arena-fg-muted">
                          Connect a Write-scoped Are.na token (and hold group
                          admin permissions) to generate or revoke invite links.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}
