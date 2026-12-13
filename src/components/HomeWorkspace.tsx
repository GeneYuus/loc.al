"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, ExternalLink, Plus, RefreshCw } from "lucide-react";
import { ArenaConnectModal } from "@/components/ArenaConnectModal";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import { DiscoveryFeedPanel } from "@/components/DiscoveryFeedPanel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { NewChannelModal } from "@/components/NewChannelModal";
import { TopBar } from "@/components/TopBar";
import { mergeUnifiedFeedItems } from "@/lib/unified-feed";
import { toMediaUrl } from "@/lib/media-url";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaFeedActivityItem,
  ArenaFeedResponse,
  BridgeJobStatus,
  ChannelSummary,
  FeedGroupItem,
  FeedResponse,
  UserSummary,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type HomeTab = "feed" | "channels";
type FeedMode = "chronological" | "discovery";
type FeedSourceFilter = "all" | "local" | "arena";
type VisibilityFilter = "all" | ChannelVisibility;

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

function formatFeedTimestamp(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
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

export function HomeWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, arenaConnection, promptSignIn } = useAuth();

  const initialTab: HomeTab =
    searchParams.get("tab") === "channels" ? "channels" : "feed";
  const initialFeedMode: FeedMode =
    searchParams.get("mode") === "discovery" ? "discovery" : "chronological";

  const [activeTab, setActiveTab] = useState<HomeTab>(initialTab);
  const [feedMode, setFeedMode] = useState<FeedMode>(initialFeedMode);
  const [feedSource, setFeedSource] = useState<FeedSourceFilter>("all");
  const [visibilityFilter, setVisibilityFilter] =
    useState<VisibilityFilter>("all");

  const [feedGroups, setFeedGroups] = useState<FeedGroupItem[]>([]);
  const [owner, setOwner] = useState<UserSummary | null>(null);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);

  // Live Are.na feed state
  const [arenaFeedItems, setArenaFeedItems] = useState<ArenaFeedActivityItem[]>(
    []
  );
  const [arenaNextCursor, setArenaNextCursor] = useState<string | null>(null);
  const [arenaHasMore, setArenaHasMore] = useState(false);
  const [arenaFeedLoadedKey, setArenaFeedLoadedKey] = useState<string | null>(
    null
  );
  const [arenaFeedLoadingMore, setArenaFeedLoadingMore] = useState(false);
  const [arenaFeedNotice, setArenaFeedNotice] = useState<string | null>(null);
  const [openConnectBlockId, setOpenConnectBlockId] = useState<number | null>(
    null
  );
  const [connectBanner, setConnectBanner] = useState<string | null>(null);

  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [arenaModalOpen, setArenaModalOpen] = useState(false);

  const arenaConnected = Boolean(authenticated && arenaConnection?.connected);
  const requestKey = `${visibilityFilter}|${reloadTick}`;
  const loading = loadedKey !== requestKey;

  const loadWorkspace = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  // Load local feed & channels
  useEffect(() => {
    let cancelled = false;
    const currentKey = `${visibilityFilter}|${reloadTick}`;

    const channelParams = new URLSearchParams({ includePreviews: "true" });
    if (visibilityFilter !== "all") {
      channelParams.set("visibility", visibilityFilter);
    }

    Promise.all([
      fetch("/api/feed?limit=24", { cache: "no-store" }),
      fetch(`/api/channels?${channelParams.toString()}`, { cache: "no-store" }),
    ])
      .then(async ([feedRes, channelsRes]) => {
        const feedData = (await feedRes.json()) as Partial<FeedResponse> & {
          error?: string;
          dbUnavailable?: boolean;
        };
        const channelsData = (await channelsRes.json()) as {
          channels?: ChannelSummary[];
          error?: string;
          dbUnavailable?: boolean;
        };
        if (cancelled) return;

        if (
          feedRes.status === 503 ||
          channelsRes.status === 503 ||
          feedData.dbUnavailable ||
          channelsData.dbUnavailable
        ) {
          setDbUnavailable(true);
          setErrorMessage(
            feedData.error ??
              channelsData.error ??
              "PostgreSQL 17 is not connected."
          );
          setFeedGroups([]);
          setChannels([]);
          return;
        }

        if (!feedRes.ok || !channelsRes.ok) {
          setDbUnavailable(false);
          setErrorMessage(
            feedData.error ?? channelsData.error ?? "Failed to load archive."
          );
          return;
        }

        setDbUnavailable(false);
        setErrorMessage(null);
        setFeedGroups(feedData.groups ?? []);
        setOwner(feedData.owner ?? null);
        setChannels(channelsData.channels ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMessage("Unable to reach loc.al server routes.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [visibilityFilter, reloadTick]);

  const arenaFeedRequestKey = `${arenaConnected}|${reloadTick}`;
  const arenaFeedLoading =
    arenaConnected && arenaFeedLoadedKey !== arenaFeedRequestKey;
  const activeArenaFeedItems = useMemo(
    () => (arenaConnected ? arenaFeedItems : []),
    [arenaConnected, arenaFeedItems]
  );
  const activeArenaFeedNotice = arenaConnected ? arenaFeedNotice : null;

  // Load live Are.na feed when signed in & connected
  useEffect(() => {
    if (!arenaConnected) {
      return;
    }

    let cancelled = false;
    const currentArenaKey = `${arenaConnected}|${reloadTick}`;

    fetch("/api/arena/feed?limit=20", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as ArenaFeedResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setArenaFeedNotice(
            data.error ?? "Could not reach Are.na live feed right now."
          );
          return;
        }
        setArenaFeedItems(data.items ?? []);
        setArenaNextCursor(data.meta?.nextCursor ?? null);
        setArenaHasMore(Boolean(data.meta?.hasMore));
        setArenaFeedNotice(data.notice ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setArenaFeedNotice("Could not reach Are.na live feed right now.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setArenaFeedLoadedKey(currentArenaKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [arenaConnected, reloadTick]);

  const handleLoadMoreArenaFeed = async () => {
    if (!arenaNextCursor || arenaFeedLoadingMore) return;
    setArenaFeedLoadingMore(true);
    try {
      const res = await fetch(
        `/api/arena/feed?limit=20&next=${encodeURIComponent(arenaNextCursor)}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as ArenaFeedResponse & {
        error?: string;
      };
      if (!res.ok) {
        setArenaFeedNotice(data.error ?? "Unable to load older Are.na activity.");
        return;
      }
      setArenaFeedItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of data.items ?? []) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      setArenaNextCursor(data.meta?.nextCursor ?? null);
      setArenaHasMore(Boolean(data.meta?.hasMore));
    } finally {
      setArenaFeedLoadingMore(false);
    }
  };

  const effectiveSourceFilter: FeedSourceFilter = arenaConnected
    ? feedSource
    : "local";

  const unifiedEntries = useMemo(
    () =>
      mergeUnifiedFeedItems(
        feedGroups,
        activeArenaFeedItems,
        effectiveSourceFilter
      ),
    [feedGroups, activeArenaFeedItems, effectiveSourceFilter]
  );

  const publicExploreChannels = useMemo(
    () => channels.filter((c) => c.visibility !== "private").slice(0, 6),
    [channels]
  );

  const handleChannelCreated = (channel: ChannelSummary) => {
    setChannels((prev) => [channel, ...prev]);
    router.push(`/${channel.ownerUsername}/${channel.slug}`);
  };

  const handleJobQueued = (job: BridgeJobStatus) => {
    setConnectBanner(
      `Queued “${job.name}” to mirror locally and connect to your channel.`
    );
    window.setTimeout(() => setConnectBanner(null), 6000);
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar onChannelCreated={handleChannelCreated} />

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8">
        {/* Classic Are.na Hairline Navigation Bar */}
        <section className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-arena-border">
          <nav
            role="tablist"
            aria-label="Home views"
            className="flex items-center gap-6"
          >
            {(
              [
                {
                  id: "feed",
                  label: "Feed",
                  active: activeTab === "feed" && feedMode === "chronological",
                  onSelect: () => {
                    setActiveTab("feed");
                    setFeedMode("chronological");
                  },
                },
                {
                  id: "discovery",
                  label: "Discovery",
                  active: activeTab === "feed" && feedMode === "discovery",
                  onSelect: () => {
                    setActiveTab("feed");
                    setFeedMode("discovery");
                  },
                },
                {
                  id: "channels",
                  label: `Channels${channels.length > 0 ? ` (${channels.length})` : ""}`,
                  active: activeTab === "channels",
                  onSelect: () => setActiveTab("channels"),
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={tab.active}
                onClick={tab.onSelect}
                className={cn(
                  "-mb-px cursor-pointer whitespace-nowrap border-b-2 pb-3 text-sm transition-colors",
                  tab.active
                    ? "border-arena-fg font-medium text-arena-fg"
                    : "border-transparent text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3 text-xs">
            {/* Inline Source Filter (Feed when Are.na connected) */}
            {activeTab === "feed" &&
              feedMode === "chronological" &&
              arenaConnected && (
                <div
                  role="group"
                  aria-label="Filter feed source"
                  className="flex items-center gap-3 text-arena-fg-muted"
                >
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "local", label: "Local" },
                      { id: "arena", label: "Are.na" },
                    ] as const
                  ).map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      onClick={() => setFeedSource(source.id)}
                      className={cn(
                        "cursor-pointer transition-colors",
                        feedSource === source.id
                          ? "font-medium text-arena-fg underline underline-offset-4"
                          : "hover:text-arena-fg"
                      )}
                    >
                      {source.label}
                    </button>
                  ))}
                </div>
              )}

            {/* Inline Visibility Filter (All Channels view) */}
            {activeTab === "channels" && (
              <div
                role="group"
                aria-label="Filter channels by visibility"
                className="flex items-center gap-3 text-arena-fg-muted"
              >
                {(["all", "open", "closed", "private"] as const).map((vis) => (
                  <button
                    key={vis}
                    type="button"
                    onClick={() => setVisibilityFilter(vis)}
                    className={cn(
                      "cursor-pointer capitalize transition-colors",
                      visibilityFilter === vis
                        ? "font-medium text-arena-fg underline underline-offset-4"
                        : "hover:text-arena-fg"
                    )}
                  >
                    {vis}
                  </button>
                ))}
              </div>
            )}

            {/* Quiet 1-click Are.na Connection / Sync trigger */}
            {arenaConnected ? (
              <button
                type="button"
                onClick={() => setArenaModalOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 text-arena-open-fg transition-opacity hover:opacity-75"
              >
                <span className="arena-mono-axis">
                  @{arenaConnection?.arenaUsername || "are.na"}
                </span>
                <span aria-hidden="true" className="text-arena-fg-subtle">
                  ·
                </span>
                <span className="text-arena-fg-muted hover:text-arena-fg">
                  Sync
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setArenaModalOpen(true)}
                className="cursor-pointer text-arena-fg-secondary transition-colors hover:text-arena-fg hover:underline underline-offset-4"
              >
                Connect Are.na
              </button>
            )}

            {owner && (
              <Link
                href={`/${encodeURIComponent(owner.username)}`}
                className="hidden text-arena-fg-muted transition-colors hover:text-arena-fg sm:inline"
              >
                @{owner.username}
              </Link>
            )}
          </div>
        </section>

        {connectBanner && (
          <div className="mt-5 flex items-center justify-between gap-3 rounded-[3px] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
            <span className="arena-wrap-anywhere">{connectBanner}</span>
            <Link
              href="/bridge"
              className="shrink-0 font-medium underline underline-offset-2"
            >
              View Bridge
            </Link>
          </div>
        )}

        {/* PostgreSQL Offline / Error State */}
        {dbUnavailable ? (
          <section className="mx-auto my-16 max-w-xl rounded-[3px] border border-arena-border bg-arena-surface p-6 sm:p-8">
            <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
              <ArenaIcon name="ArenaLogo" size={13} />
              <span>PostgreSQL 17 connection required</span>
            </div>
            <h2 className="mt-3 text-lg font-medium text-arena-fg">
              Database not attached in this environment
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-arena-fg-secondary">
              {errorMessage}
            </p>
            <p className="mt-3 text-xs leading-relaxed text-arena-fg-muted">
              Configure{" "}
              <span className="arena-mono-axis">DATABASE_URL</span> (or{" "}
              <span className="arena-mono-axis">PGHOST</span> /{" "}
              <span className="arena-mono-axis">PGUSER</span> /{" "}
              <span className="arena-mono-axis">PGDATABASE</span>) to enable
              live channels, blocks, connections, and search.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={loadWorkspace}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry connection</span>
              </button>
              <Link
                href="/settings"
                className="inline-flex items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                <span>Open Settings &amp; Themes</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </section>
        ) : errorMessage ? (
          <section className="my-10 rounded-[3px] border border-arena-private-border bg-arena-private-bg p-5 text-sm text-arena-private-fg">
            {errorMessage}
          </section>
        ) : loading ? (
          <section className="py-16 text-center text-sm text-arena-fg-muted">
            Loading archive...
          </section>
        ) : activeTab === "feed" && feedMode === "discovery" ? (
          /* VIEW 1B: RECENCY-SKEWED DISCOVERY FEED */
          <DiscoveryFeedPanel
            channels={channels}
            onVaultUpdated={loadWorkspace}
            onChannelCreated={(channel) =>
              setChannels((prev) => [channel, ...prev])
            }
          />
        ) : activeTab === "feed" ? (
          /* VIEW 1A: UNIFIED REVERSE-CHRONOLOGICAL FEED */
          <div className="space-y-10 pt-8">
            {activeArenaFeedNotice && arenaConnected && feedSource !== "local" && (
              <div className="rounded-[3px] border border-arena-border bg-arena-surface px-4 py-2.5 text-xs text-arena-fg-muted">
                {activeArenaFeedNotice}
              </div>
            )}

            {/* Guest / Explore Public Channels Strip (zero login wall) */}
            {!authenticated && publicExploreChannels.length > 0 && (
              <section
                aria-label="Explore public channels"
                className="space-y-3 border-b border-arena-border pb-8"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                      Explore Public Channels
                    </h2>
                    <p className="mt-0.5 text-xs text-arena-fg-muted">
                      Browsing public and open local boards without signing in.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("channels")}
                    className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    Browse all ({channels.length})
                  </button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {publicExploreChannels.map((channel) => (
                    <Link
                      key={channel.id}
                      href={`/${channel.ownerUsername}/${channel.slug}`}
                      className={cn(
                        "flex min-w-0 items-center justify-between gap-3 rounded-[3px] border bg-arena-bg px-4 py-3 transition-colors hover:bg-arena-surface",
                        VISIBILITY_BORDER[channel.visibility]
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            "truncate text-sm font-medium",
                            VISIBILITY_TEXT[channel.visibility]
                          )}
                        >
                          {channel.title}
                        </p>
                        <p className="truncate text-[11px] text-arena-fg-muted">
                          @{channel.ownerUsername} · {channel.visibility}
                        </p>
                      </div>
                      <span className="arena-mono-axis shrink-0 text-xs text-arena-fg-muted">
                        {channel.blockCount}
                      </span>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {unifiedEntries.length === 0 ? (
              <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-14 text-center">
                <p className="text-sm font-medium text-arena-fg">
                  {arenaFeedLoading
                    ? "Loading live Are.na feed..."
                    : "Your chronological feed is quiet"}
                </p>
                <p className="mt-1.5 text-xs text-arena-fg-muted">
                  Create a channel and add files, URLs, or Markdown notes — or
                  connect your Are.na account to stream live activity.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (!authenticated) {
                        promptSignIn("create a new channel");
                        return;
                      }
                      setNewChannelOpen(true);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>New Channel</span>
                  </button>
                  {channels.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab("channels")}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                    >
                      <span>Browse All Channels ({channels.length})</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="divide-y divide-arena-border">
                {unifiedEntries.map((entry) => {
                  if (entry.source === "local") {
                    const group = entry.localGroup;
                    const groupBlockIds = group.blocks.map((b) => b.id);
                    return (
                      <section
                        key={entry.key}
                        aria-label={`Activity in ${group.channel.title}`}
                        className="py-8 first:pt-0"
                      >
                        {/* Grouped Local Activity Header */}
                        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-3">
                          <p className="arena-wrap-anywhere min-w-0 text-sm leading-relaxed text-arena-fg-secondary">
                            <Link
                              href={`/${encodeURIComponent(group.actorUsername)}`}
                              className="font-medium text-arena-fg hover:underline"
                            >
                              {group.actorFullName || group.actorUsername}
                            </Link>{" "}
                            connected{" "}
                            <span className="arena-mono-axis font-medium text-arena-fg">
                              {group.connectedCount}
                            </span>{" "}
                            {group.connectedCount === 1 ? "block" : "blocks"} to{" "}
                            <Link
                              href={`/${encodeURIComponent(
                                group.channel.ownerUsername
                              )}/${encodeURIComponent(group.channel.slug)}`}
                              className={cn(
                                "inline-flex items-baseline gap-1.5 font-medium hover:underline",
                                VISIBILITY_TEXT[group.channel.visibility]
                              )}
                            >
                              <ArenaIcon
                                name={VISIBILITY_ICON[group.channel.visibility]}
                                size={12}
                              />
                              <span>{group.channel.title}</span>
                            </Link>
                          </p>

                          <div className="flex shrink-0 items-center gap-3 text-xs text-arena-fg-muted">
                            <span className="arena-mono-axis">
                              {formatFeedTimestamp(group.latestConnectedAt)}
                            </span>
                            <Link
                              href={`/${encodeURIComponent(
                                group.channel.ownerUsername
                              )}/${encodeURIComponent(group.channel.slug)}`}
                              className="inline-flex items-center gap-1 hover:text-arena-fg hover:underline"
                            >
                              <span>View channel</span>
                              <ArrowRight
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                            </Link>
                          </div>
                        </div>

                        {/* Horizontal 1:1 Block Preview Strip */}
                        <div className="flex gap-4 overflow-x-auto pb-2 sm:gap-5">
                          {group.blocks.map((block) => (
                            <div
                              key={`${group.id}-${block.id}`}
                              className="w-[196px] shrink-0 sm:w-[232px]"
                            >
                              <BlockCard
                                block={block}
                                onOpen={(b) =>
                                  openBlockModal(
                                    b.id,
                                    groupBlockIds,
                                    loadWorkspace
                                  )
                                }
                                onConnectionsChanged={loadWorkspace}
                              />
                            </div>
                          ))}
                        </div>
                      </section>
                    );
                  }

                  // Live Are.na Activity Row
                  const activity = entry.arenaActivity;
                  const block = activity.block;
                  const targetChannel = activity.targetChannel;
                  const isConnectOpen =
                    block !== null &&
                    openConnectBlockId === block.arenaBlockId;

                  return (
                    <section
                      key={entry.key}
                      aria-label={`Are.na activity by ${activity.actor.name}`}
                      className="py-7 first:pt-0"
                    >
                      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
                        <p className="arena-wrap-anywhere min-w-0 text-sm leading-relaxed text-arena-fg-secondary">
                          <Link
                            href={`/bridge?q=${encodeURIComponent(`@${activity.actor.slug}`)}`}
                            className="font-medium text-arena-fg hover:underline"
                          >
                            {activity.actor.name}
                          </Link>{" "}
                          {activity.actionLabel}{" "}
                          {targetChannel ? (
                            <Link
                              href={`/bridge?q=${encodeURIComponent(
                                targetChannel.arenaUrl
                              )}`}
                              className={cn(
                                "font-medium hover:underline",
                                VISIBILITY_TEXT[targetChannel.visibility]
                              )}
                            >
                              {targetChannel.title}
                            </Link>
                          ) : activity.subjectLabel ? (
                            <span className="font-medium text-arena-fg">
                              {activity.subjectLabel}
                            </span>
                          ) : null}
                        </p>

                        <div className="flex shrink-0 items-center gap-3 text-xs text-arena-fg-muted">
                          <span className="arena-mono-axis uppercase tracking-wider text-[10px] text-arena-fg-subtle">
                            Are.na
                          </span>
                          <span className="arena-mono-axis">
                            {formatFeedTimestamp(activity.createdAt)}
                          </span>
                          {activity.arenaUrl && (
                            <a
                              href={activity.arenaUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 hover:text-arena-fg hover:underline"
                            >
                              <span>Open</span>
                              <ExternalLink
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                            </a>
                          )}
                        </div>
                      </div>

                      {activity.commentBody && (
                        <p className="arena-wrap-anywhere mb-4 max-w-2xl whitespace-pre-wrap border-l-2 border-arena-border pl-3.5 text-sm leading-relaxed text-arena-fg-secondary">
                          {activity.commentBody}
                        </p>
                      )}

                      {block && (
                        <div className="relative flex max-w-2xl flex-col gap-4 rounded-[3px] border border-arena-border bg-arena-surface/50 p-3.5 sm:flex-row sm:items-center">
                          <div className="flex h-28 w-28 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-bg">
                            {block.thumbnailUrl || block.previewImageUrl ? (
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
                              <span className="line-clamp-4 p-2 text-[11px] leading-snug text-arena-fg-muted">
                                {block.contentMd || block.title || block.type}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="space-y-1">
                              <p className="arena-wrap-anywhere text-sm font-medium text-arena-fg">
                                {block.title || `Untitled ${block.type}`}
                              </p>
                              <p className="arena-mono-axis text-[11px] text-arena-fg-muted">
                                {block.type} · #{block.arenaBlockId}
                                {block.sourceUrl ? ` · ${block.sourceUrl}` : ""}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenConnectBlockId(
                                    isConnectOpen ? null : block.arenaBlockId
                                  )
                                }
                                className="inline-flex cursor-pointer items-center gap-1 rounded-[3px] border border-arena-fg bg-arena-fg px-2.5 py-1 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                              >
                                <span>Connect &rarr;</span>
                              </button>
                              <Link
                                href={`/bridge?q=${encodeURIComponent(block.arenaUrl)}`}
                                className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                              >
                                <span>Inspect in Bridge</span>
                              </Link>
                            </div>
                          </div>

                          {isConnectOpen && (
                            <div className="absolute top-full left-0 z-40 mt-2">
                              <BridgeConnectPopover
                                arenaBlockId={block.arenaBlockId}
                                blockTitle={block.title}
                                open={isConnectOpen}
                                onClose={() => setOpenConnectBlockId(null)}
                                onJobQueued={handleJobQueued}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}

            {/* Cursor Pagination for Live Are.na Feed */}
            {arenaConnected &&
              effectiveSourceFilter !== "local" &&
              arenaHasMore &&
              arenaNextCursor && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    disabled={arenaFeedLoadingMore}
                    onClick={() => void handleLoadMoreArenaFeed()}
                    className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                  >
                    {arenaFeedLoadingMore
                      ? "Loading older Are.na activity..."
                      : "Load more Are.na activity"}
                  </button>
                </div>
              )}
          </div>
        ) : (
          /* VIEW 2: ALL CHANNELS DIRECTORY */
          <section aria-label="All channels" className="pt-8">
            <div className="mb-5 flex items-center justify-between gap-4">
              <span className="text-xs text-arena-fg-muted">
                Showing{" "}
                <span className="arena-mono-axis">{channels.length}</span>{" "}
                {channels.length === 1 ? "channel" : "channels"}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (!authenticated) {
                    promptSignIn("create a new channel");
                    return;
                  }
                  setNewChannelOpen(true);
                }}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-arena-fg-muted hover:text-arena-fg"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>New Channel</span>
              </button>
            </div>

            {channels.length === 0 ? (
              <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                <p className="text-sm text-arena-fg-secondary">
                  No channels match this filter yet.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (!authenticated) {
                      promptSignIn("create a new channel");
                      return;
                    }
                    setNewChannelOpen(true);
                  }}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Create channel</span>
                </button>
              </div>
            ) : (
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                {channels.map((channel) => (
                  <Link
                    key={channel.id}
                    href={`/${channel.ownerUsername}/${channel.slug}`}
                    className={cn(
                      "group flex min-w-0 flex-col justify-between rounded-[3px] border bg-arena-bg p-5 transition-colors hover:bg-arena-surface",
                      VISIBILITY_BORDER[channel.visibility]
                    )}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs text-arena-fg-muted">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 capitalize",
                            VISIBILITY_TEXT[channel.visibility]
                          )}
                        >
                          <ArenaIcon
                            name={VISIBILITY_ICON[channel.visibility]}
                            size={12}
                          />
                          <span>{channel.visibility}</span>
                        </span>
                        <span className="arena-mono-axis shrink-0">
                          {channel.blockCount}{" "}
                          {channel.blockCount === 1 ? "block" : "blocks"}
                        </span>
                      </div>

                      <h2
                        className={cn(
                          "truncate text-lg font-medium tracking-tight",
                          VISIBILITY_TEXT[channel.visibility]
                        )}
                      >
                        {channel.title}
                      </h2>

                      {channel.descriptionMd && (
                        <p className="arena-wrap-anywhere line-clamp-2 text-xs leading-relaxed text-arena-fg-muted">
                          {channel.descriptionMd}
                        </p>
                      )}
                    </div>

                    {/* 4-slot 1:1 Mini Preview Strip */}
                    <div className="mt-4 grid grid-cols-4 gap-2">
                      {[0, 1, 2, 3].map((slot) => {
                        const preview = channel.previewBlocks?.[slot];
                        const thumbUrl = preview
                          ? toMediaUrl(
                              preview.thumbFilePath || preview.localFilePath
                            )
                          : null;

                        return (
                          <div
                            key={slot}
                            className="flex aspect-square items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface"
                          >
                            {preview ? (
                              thumbUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={thumbUrl}
                                  alt={preview.title || preview.type}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <span className="arena-wrap-anywhere line-clamp-3 p-1.5 text-[10px] leading-tight text-arena-fg-muted">
                                  {preview.title ||
                                    preview.contentMd ||
                                    preview.type}
                                </span>
                              )
                            ) : (
                              <span
                                aria-hidden="true"
                                className="text-arena-fg-subtle opacity-30"
                              >
                                ·
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      <NewChannelModal
        open={newChannelOpen}
        onClose={() => setNewChannelOpen(false)}
        onCreated={handleChannelCreated}
      />

      <ArenaConnectModal
        open={arenaModalOpen}
        onClose={() => setArenaModalOpen(false)}
        onSynced={loadWorkspace}
      />
    </div>
  );
}
