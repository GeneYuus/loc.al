"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw, Upload, X } from "lucide-react";
import { AddBlockCard } from "@/components/AddBlockCard";
import { useChromeChannelContext } from "@/components/AppChrome";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { ChannelHeader } from "@/components/ChannelHeader";
import { ChannelTableView } from "@/components/ChannelTableView";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { PaginationBar } from "@/components/PaginationBar";
import { seedBlockPreviews } from "@/lib/block-cache";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
  paginateItems,
  parsePageParam,
} from "@/lib/pagination";
import {
  channelRouteKey,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  setCachedRoute,
} from "@/lib/route-cache";
import type {
  BlockSummary,
  ChannelDetail,
  ChannelSortMode,
  ChannelSummary,
  ChannelViewMode,
  ConnectionWithBlock,
} from "@/lib/types";

export interface ChannelWorkspaceProps {
  username: string;
  slug: string;
}

function parseViewMode(raw: string | null): ChannelViewMode {
  if (raw === "table" || raw === "present" || raw === "grid") {
    return raw;
  }
  return "grid";
}

function parseSortMode(raw: string | null): ChannelSortMode {
  if (raw === "newest" || raw === "oldest" || raw === "manual") {
    return raw;
  }
  return "manual";
}

const PresentationMode = dynamic(
  () =>
    import("@/components/PresentationMode").then((m) => m.PresentationMode),
  { ssr: false }
);

interface ChannelPayload {
  channel?: ChannelDetail;
  error?: string;
  dbUnavailable?: boolean;
}

export function ChannelWorkspace({ slug }: ChannelWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, preferences, promptSignIn } = useAuth();

  const viewMode = parseViewMode(
    searchParams.get("view") ?? preferences.defaultChannelView
  );
  const sortMode = parseSortMode(searchParams.get("sort"));
  const currentPage = parsePageParam(searchParams.get("page"));
  const lastNonPresentViewRef = useRef<"grid" | "table">(
    preferences.defaultChannelView
  );

  const cacheKey = channelRouteKey(slug);
  const initialCached = getCachedRoute<ChannelPayload>(cacheKey);

  const [channel, setChannel] = useState<ChannelDetail | null>(
    initialCached?.data.channel ?? null
  );
  const [loadedSlug, setLoadedSlug] = useState<string | null>(
    initialCached?.data.channel ? slug : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const loading = loadedSlug !== slug && !error;

  useChromeChannelContext(channel?.id ?? null);

  const handleViewModeChange = useCallback(
    (nextMode: ChannelViewMode) => {
      if (viewMode === "grid" || viewMode === "table") {
        lastNonPresentViewRef.current = viewMode;
      }
      if (nextMode === "grid" || nextMode === "table") {
        lastNonPresentViewRef.current = nextMode;
      }
      const nextUrl = buildUrlWithParams(pathname, searchParams, {
        view: nextMode === "grid" ? null : nextMode,
      });
      router.push(nextUrl, { scroll: false });
    },
    [pathname, router, searchParams, viewMode]
  );

  const handleSortModeChange = useCallback(
    (nextSort: ChannelSortMode) => {
      const nextUrl = buildUrlWithParams(pathname, searchParams, {
        sort: nextSort === "manual" ? null : nextSort,
        page: null,
      });
      router.push(nextUrl, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const nextUrl = buildUrlWithParams(pathname, searchParams, {
        page: nextPage > 1 ? nextPage : null,
      });
      router.push(nextUrl, { scroll: true });
    },
    [pathname, router, searchParams]
  );

  // Drag-and-drop file upload overlay
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<string | null>(null);

  // Drag-to-reorder block state (active when sortMode === 'manual')
  const [draggedConnectionId, setDraggedConnectionId] = useState<string | null>(
    null
  );
  const [dragOverConnectionId, setDragOverConnectionId] = useState<
    string | null
  >(null);

  const loadChannel = useCallback(() => {
    invalidateRouteCache(channelRouteKey(slug));
    setReloadTick((t) => t + 1);
  }, [slug]);

  useEffect(() => {
    let cancelled = false;
    const key = channelRouteKey(slug);

    const applyPayload = (data: ChannelPayload) => {
      if (cancelled) return;
      if (data.dbUnavailable) {
        setDbUnavailable(true);
        setError(data.error ?? "PostgreSQL 17 is not connected.");
        setChannel(null);
      } else if (!data.channel) {
        setDbUnavailable(false);
        setError(data.error ?? "Channel not found.");
        setChannel(null);
      } else {
        setDbUnavailable(false);
        setError(null);
        setChannel(data.channel);
      }
      setLoadedSlug(slug);
    };

    const cached = getCachedRoute<ChannelPayload>(key);
    if (cached?.data.channel && reloadTick === 0) {
      const timer = window.setTimeout(() => {
        applyPayload(cached.data);
      }, 0);
      void fetchRouteSWR<ChannelPayload>(
        key,
        async () => {
          const response = await fetch(key, { cache: "no-store" });
          const data = (await response.json()) as ChannelPayload;
          if (response.status === 503 || data.dbUnavailable) {
            return {
              dbUnavailable: true,
              error: data.error ?? "PostgreSQL 17 is not connected.",
            };
          }
          if (!response.ok || !data.channel) {
            return {
              error: data.error ?? "Channel not found.",
            };
          }
          return data;
        },
        {
          onUpdate: applyPayload,
        }
      ).catch(() => undefined);

      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    fetchRouteSWR<ChannelPayload>(
      key,
      async () => {
        const response = await fetch(key, { cache: "no-store" });
        const data = (await response.json()) as ChannelPayload;
        if (response.status === 503 || data.dbUnavailable) {
          return {
            dbUnavailable: true,
            error: data.error ?? "PostgreSQL 17 is not connected.",
          };
        }
        if (!response.ok || !data.channel) {
          return {
            error: data.error ?? "Channel not found.",
          };
        }
        return data;
      },
      {
        force: reloadTick > 0,
        onUpdate: applyPayload,
      }
    )
      .then((data) => {
        applyPayload(data);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to load channel.");
          setLoadedSlug(slug);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [slug, reloadTick]);

  useEffect(() => {
    return subscribeBlockCreatedEvent((detail) => {
      if (!channel?.id) return;
      if (!detail.channelIds.includes(channel.id)) return;
      if (detail.connection && detail.connection.channelId === channel.id) {
        const nextConn = detail.connection;
        setChannel((prev) => {
          if (!prev || prev.id !== channel.id) return prev;
          if (
            prev.connections.some(
              (c) => c.connectionId === nextConn.connectionId
            )
          ) {
            return prev;
          }
          return {
            ...prev,
            blockCount: prev.blockCount + 1,
            connections: [nextConn, ...prev.connections],
          };
        });
      } else {
        loadChannel();
      }
    });
  }, [channel?.id, loadChannel]);

  const connections = useMemo(() => {
    const raw = channel?.connections ?? [];
    if (sortMode === "manual") return raw;
    const copy = [...raw];
    copy.sort((a, b) => {
      const timeA = new Date(a.connectedAt).getTime();
      const timeB = new Date(b.connectedAt).getTime();
      return sortMode === "newest" ? timeB - timeA : timeA - timeB;
    });
    return copy;
  }, [channel?.connections, sortMode]);

  useEffect(() => {
    if (channel?.connections?.length) {
      seedBlockPreviews(channel.connections.map((c) => c.block));
    }
  }, [channel?.connections]);

  const paginatedConnections = useMemo(
    () => paginateItems(connections, currentPage, DEFAULT_GRID_PAGE_SIZE),
    [connections, currentPage]
  );

  const siblingBlockIds = useMemo(
    () =>
      connections
        .filter((c) => c.block.type !== "Channel")
        .map((c) => c.blockId),
    [connections]
  );

  const handleOpenBlock = useCallback(
    (blockOrId: BlockSummary | string) => {
      if (typeof blockOrId === "string") {
        const match = connections.find((c) => c.blockId === blockOrId)?.block;
        openBlockModal(blockOrId, siblingBlockIds, loadChannel, match);
      } else {
        openBlockModal(blockOrId.id, siblingBlockIds, loadChannel, blockOrId);
      }
    },
    [connections, loadChannel, openBlockModal, siblingBlockIds]
  );

  const handleChannelUpdated = (updated: ChannelSummary) => {
    invalidateRouteCache("/api/channels");
    invalidateRouteCache("/api/feed");
    invalidateRouteCache("/api/users");
    setChannel((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...updated };
      setCachedRoute(channelRouteKey(updated.slug), { channel: next });
      return next;
    });
    if (updated.slug !== slug) {
      router.replace(`/${updated.ownerUsername}/${updated.slug}`);
    }
  };

  const handleBlockAdded = (conn: ConnectionWithBlock) => {
    invalidateRouteCache("/api/channels");
    invalidateRouteCache("/api/feed");
    invalidateRouteCache("/api/blocks");
    invalidateRouteCache("/api/users");
    setChannel((prev) => {
      if (!prev) return prev;
      const next = {
        ...prev,
        blockCount: prev.blockCount + 1,
        connections: [conn, ...prev.connections],
      };
      setCachedRoute(channelRouteKey(slug), { channel: next });
      return next;
    });
  };

  const isOwnChannel = channel?.isOwnChannel !== false;

  const handleDisconnect = async (connectionId: string) => {
    if (!isOwnChannel) return;
    if (!authenticated) {
      promptSignIn("disconnect blocks from this channel");
      return;
    }
    const res = await fetch(
      `/api/connections?connectionId=${encodeURIComponent(connectionId)}`,
      { method: "DELETE" }
    );
    if (res.status === 401) {
      promptSignIn("disconnect blocks from this channel");
      return;
    }
    if (res.ok) {
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      setChannel((prev) => {
        if (!prev) return prev;
        const next = {
          ...prev,
          blockCount: Math.max(0, prev.blockCount - 1),
          connections: prev.connections.filter(
            (c) => c.connectionId !== connectionId
          ),
        };
        setCachedRoute(channelRouteKey(slug), { channel: next });
        return next;
      });
    }
  };

  const handleTogglePin = async (conn: ConnectionWithBlock) => {
    if (!isOwnChannel) return;
    if (!authenticated) {
      promptSignIn("pin or unpin blocks");
      return;
    }
    const res = await fetch("/api/connections", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connectionId: conn.connectionId,
        isPinned: !conn.isPinned,
      }),
    });
    if (res.status === 401) {
      promptSignIn("pin or unpin blocks");
      return;
    }
    if (res.ok) {
      loadChannel();
    }
  };

  const handleReorderDrop = async (targetConnectionId: string) => {
    if (!isOwnChannel) {
      setDraggedConnectionId(null);
      setDragOverConnectionId(null);
      return;
    }
    if (!authenticated) {
      setDraggedConnectionId(null);
      setDragOverConnectionId(null);
      promptSignIn("reorder blocks in this channel");
      return;
    }
    if (
      sortMode !== "manual" ||
      !channel ||
      !draggedConnectionId ||
      draggedConnectionId === targetConnectionId
    ) {
      setDraggedConnectionId(null);
      setDragOverConnectionId(null);
      return;
    }

    const list = [...channel.connections];
    const fromIndex = list.findIndex(
      (c) => c.connectionId === draggedConnectionId
    );
    const toIndex = list.findIndex(
      (c) => c.connectionId === targetConnectionId
    );
    if (fromIndex === -1 || toIndex === -1) {
      setDraggedConnectionId(null);
      setDragOverConnectionId(null);
      return;
    }

    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);

    const prevItem = list[toIndex - 1];
    const nextItem = list[toIndex + 1];
    let newPosition: number;
    if (prevItem && nextItem) {
      newPosition = (prevItem.position + nextItem.position) / 2;
    } else if (nextItem) {
      newPosition = nextItem.position - 1000;
    } else if (prevItem) {
      newPosition = prevItem.position + 1000;
    } else {
      newPosition = 1000;
    }

    const updatedMoved = { ...moved, position: newPosition };
    list[toIndex] = updatedMoved;

    setChannel({ ...channel, connections: list });
    setDraggedConnectionId(null);
    setDragOverConnectionId(null);

    await fetch("/api/connections", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connectionId: moved.connectionId,
        position: newPosition,
      }),
    });
    setCachedRoute(channelRouteKey(slug), {
      channel: { ...channel, connections: list },
    });
  };

  // Full-channel drag-and-drop file upload handlers
  const handleCanvasDragOver = (e: React.DragEvent) => {
    if (!isOwnChannel) return;
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      setIsFileDragging(true);
    }
  };

  const handleCanvasDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsFileDragging(false);
    }
  };

  const handleCanvasDrop = async (e: React.DragEvent) => {
    if (!isOwnChannel || !e.dataTransfer.files || e.dataTransfer.files.length === 0 || !channel) {
      setIsFileDragging(false);
      return;
    }
    e.preventDefault();
    setIsFileDragging(false);
    if (!authenticated) {
      promptSignIn("upload files to this channel");
      return;
    }
    setUploadingFiles(true);
    setUploadFeedback(null);

    const droppedFiles = Array.from(e.dataTransfer.files);
    let uploadedCount = 0;
    let lastErr: string | null = null;

    for (const file of droppedFiles) {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("channelId", channel.id);

      try {
        const res = await fetch("/api/blocks", {
          method: "POST",
          body: formData,
        });
        const data = (await res.json()) as {
          connection?: ConnectionWithBlock;
          error?: string;
        };
        if (res.ok && data.connection) {
          handleBlockAdded(data.connection);
          uploadedCount++;
        } else {
          lastErr = data.error ?? `Failed to upload ${file.name}`;
        }
      } catch {
        lastErr = `Network error uploading ${file.name}`;
      }
    }

    setUploadingFiles(false);
    if (lastErr) {
      setUploadFeedback(lastErr);
    } else if (uploadedCount > 0) {
      setUploadFeedback(
        `Added ${uploadedCount} ${uploadedCount === 1 ? "file" : "files"} to channel.`
      );
      window.setTimeout(() => setUploadFeedback(null), 2600);
    }
  };

  return (
    <div
      className="relative min-h-screen bg-arena-bg text-arena-fg"
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={(e) => void handleCanvasDrop(e)}
    >
      {/* Drag-and-drop Upload Veil */}
      {isFileDragging && (
        <div className="pointer-events-none fixed inset-4 z-40 flex items-center justify-center rounded-[3px] border-2 border-dashed border-arena-fg bg-arena-bg/90">
          <div className="flex flex-col items-center gap-2 text-center">
            <Upload className="h-6 w-6 text-arena-fg" aria-hidden="true" />
            <p className="text-sm font-medium text-arena-fg">
              Drop files to upload to {channel?.title ?? "this channel"}
            </p>
            <p className="text-xs text-arena-fg-muted">
              PNG, JPEG, WebP, GIF, SVG, PDF, MP4, MP3, TXT, Markdown
            </p>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-10">
        {loading ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading channel...
          </p>
        ) : dbUnavailable || error || !channel ? (
          <div className="mx-auto my-12 max-w-lg rounded-[3px] border border-arena-border bg-arena-surface p-8">
            <h1 className="text-lg font-medium text-arena-fg">
              {dbUnavailable ? "PostgreSQL not connected" : "Channel unavailable"}
            </h1>
            <p className="mt-2 text-sm text-arena-fg-secondary">
              {error ?? "Channel could not be found."}
            </p>
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={loadChannel}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
              <Link
                href="/"
                className="rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg"
              >
                Back to Feed
              </Link>
            </div>
          </div>
        ) : (
          <>
            <ChannelHeader
              channel={channel}
              viewMode={viewMode}
              sortMode={sortMode}
              onViewModeChange={handleViewModeChange}
              onSortModeChange={handleSortModeChange}
              onChannelUpdated={handleChannelUpdated}
              onChannelDeleted={() => {
                invalidateRouteCache("/api/channels");
                invalidateRouteCache("/api/feed");
                invalidateRouteCache("/api/users");
                router.push("/");
              }}
            />

            {(uploadingFiles || uploadFeedback) && (
              <div
                role="status"
                className="mt-5 flex items-center justify-between rounded-[3px] border border-arena-border bg-arena-surface px-4 py-2.5 text-xs text-arena-fg-secondary"
              >
                <span>
                  {uploadingFiles
                    ? "Uploading files to /data/media..."
                    : uploadFeedback}
                </span>
                {uploadFeedback && (
                  <button
                    type="button"
                    onClick={() => setUploadFeedback(null)}
                    aria-label="Dismiss notification"
                    className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            {/* VIEW 1: GRID */}
            {viewMode === "grid" && (
              <section className="pt-8" aria-label="Channel block grid">
                <div
                  className={
                    preferences.gridDensity === "compact"
                      ? "arena-block-grid-compact"
                      : "arena-block-grid"
                  }
                >
                  {isOwnChannel && (
                    <AddBlockCard
                      channelId={channel.id}
                      onBlockAdded={handleBlockAdded}
                    />
                  )}

                  {paginatedConnections.items.map((conn, idx) => (
                    <BlockCard
                      key={conn.connectionId}
                      block={conn.block}
                      priority={idx < 4}
                      isPinned={conn.isPinned}
                      draggable={isOwnChannel && sortMode === "manual"}
                      isDragTarget={dragOverConnectionId === conn.connectionId}
                      onOpen={(b) => handleOpenBlock(b)}
                      onTogglePin={
                        isOwnChannel ? () => void handleTogglePin(conn) : undefined
                      }
                      onDisconnect={
                        isOwnChannel
                          ? () => void handleDisconnect(conn.connectionId)
                          : undefined
                      }
                      onConnectionsChanged={loadChannel}
                      onDragStart={(e) => {
                        if (!isOwnChannel || sortMode !== "manual") return;
                        e.dataTransfer.effectAllowed = "move";
                        setDraggedConnectionId(conn.connectionId);
                      }}
                      onDragOver={(e) => {
                        if (
                          isOwnChannel &&
                          sortMode === "manual" &&
                          draggedConnectionId
                        ) {
                          e.preventDefault();
                          setDragOverConnectionId(conn.connectionId);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverConnectionId === conn.connectionId) {
                          setDragOverConnectionId(null);
                        }
                      }}
                      onDrop={(e) => {
                        if (
                          isOwnChannel &&
                          sortMode === "manual" &&
                          draggedConnectionId
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleReorderDrop(conn.connectionId);
                        }
                      }}
                    />
                  ))}
                </div>

                {connections.length > 0 && (
                  <PaginationBar
                    className="mt-8"
                    page={paginatedConnections.page}
                    totalPages={paginatedConnections.totalPages}
                    totalItems={paginatedConnections.totalItems}
                    itemLabel={connections.length === 1 ? "block" : "blocks"}
                    onPageChange={handlePageChange}
                    getPageHref={(p) =>
                      buildUrlWithParams(pathname, searchParams, {
                        page: p > 1 ? p : null,
                      })
                    }
                  />
                )}
              </section>
            )}

            {/* VIEW 2: TABLE */}
            {viewMode === "table" && (
              <div className="space-y-6">
                <ChannelTableView
                  connections={paginatedConnections.items}
                  readOnly={!isOwnChannel}
                  onOpenBlock={(b) => handleOpenBlock(b)}
                  onTogglePin={(conn) => void handleTogglePin(conn)}
                  onDisconnect={(connectionId) =>
                    void handleDisconnect(connectionId)
                  }
                  onConnectionsChanged={loadChannel}
                />
                {connections.length > 0 && (
                  <PaginationBar
                    page={paginatedConnections.page}
                    totalPages={paginatedConnections.totalPages}
                    totalItems={paginatedConnections.totalItems}
                    itemLabel={connections.length === 1 ? "block" : "blocks"}
                    onPageChange={handlePageChange}
                    getPageHref={(p) =>
                      buildUrlWithParams(pathname, searchParams, {
                        page: p > 1 ? p : null,
                      })
                    }
                  />
                )}
              </div>
            )}

            {/* VIEW 3: FULLSCREEN PRESENTATION MODE */}
            {viewMode === "present" && (
              <PresentationMode
                channelTitle={channel.title}
                connections={connections}
                onExit={() =>
                  handleViewModeChange(lastNonPresentViewRef.current)
                }
                onInspectBlock={(b) => handleOpenBlock(b)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
