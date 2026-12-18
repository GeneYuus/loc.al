"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw, Upload } from "lucide-react";
import { AddBlockCard } from "@/components/AddBlockCard";
import { useChromeChannelContext } from "@/components/AppChrome";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { ChannelHeader } from "@/components/ChannelHeader";
import { ChannelTableView } from "@/components/ChannelTableView";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import {
  UploadProgressToast,
  type UploadToastState,
} from "@/components/UploadProgressToast";
import { seedBlockPreviews } from "@/lib/block-cache";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
} from "@/lib/pagination";
import {
  channelRouteKey,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  ROUTE_CACHE_DEFAULT_STALE_MS,
  RouteFetchError,
  setCachedRoute,
} from "@/lib/route-cache";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import type {
  ArenaSyncFeedback,
  BlockSummary,
  ChannelDetail,
  ChannelSortMode,
  ChannelSummary,
  ChannelViewMode,
  ConnectionWithBlock,
} from "@/lib/types";
import {
  DEFAULT_UPLOAD_CONCURRENCY,
  parseApiJsonSafe,
  runBoundedQueue,
  validateUploadFile,
} from "@/lib/upload-queue";
import {
  emitVaultMutation,
  subscribeVaultMutation,
} from "@/lib/vault-events";

function hasDraggedFiles(dt: DataTransfer | null | undefined): boolean {
  return Boolean(dt && Array.from(dt.types).includes("Files"));
}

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
  const lastNonPresentViewRef = useRef<"grid" | "table">(
    preferences.defaultChannelView
  );

  const cacheKey = channelRouteKey(slug);
  const initialCached = getCachedRoute<ChannelPayload>(cacheKey, {
    touch: false,
  });

  const [channel, setChannel] = useState<ChannelDetail | null>(
    initialCached?.data.channel ?? null
  );
  const [loadedSlug, setLoadedSlug] = useState<string | null>(
    initialCached?.data.channel ? slug : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dbUnavailable, setDbUnavailable] = useState(false);

  // Drag-and-drop file upload overlay + non-blocking progress toast
  const [isFileDragging, setIsFileDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const [uploadToast, setUploadToast] = useState<UploadToastState | null>(null);
  const uploadToastTimerRef = useRef<number | null>(null);

  // Drag-to-reorder block state (active when sortMode === 'manual')
  const [draggedConnectionId, setDraggedConnectionId] = useState<string | null>(
    null
  );
  const [dragOverConnectionId, setDragOverConnectionId] = useState<
    string | null
  >(null);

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
      });
      router.push(nextUrl, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const loadChannel = useCallback(() => {
    invalidateRouteCache(channelRouteKey(slug));
    setReloadTick((t) => t + 1);
  }, [slug]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const key = channelRouteKey(slug);

    const applyPayload = (data: ChannelPayload) => {
      if (cancelled || !data.channel) return;
      setDbUnavailable(false);
      setError(null);
      setChannel(data.channel);
      setLoadedSlug(slug);
    };

    const fetcher = async (): Promise<ChannelPayload> => {
      const data = await fetchJsonRoute<ChannelPayload>(key);
      if (!data.channel) {
        throw new RouteFetchError(data.error ?? "Channel not found.", {
          status: 404,
        });
      }
      return data;
    };

    const cached = getCachedRoute<ChannelPayload>(key, { touch: true });
    if (cached?.data.channel && reloadTick === 0) {
      queueMicrotask(() => {
        applyPayload(cached.data);
      });
      if (Date.now() - cached.fetchedAt >= ROUTE_CACHE_DEFAULT_STALE_MS) {
        void fetchRouteSWR<ChannelPayload>(key, fetcher, {
          signal: controller.signal,
          onUpdate: applyPayload,
        }).catch(() => undefined);
      }

      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    fetchRouteSWR<ChannelPayload>(key, fetcher, {
      force: reloadTick > 0,
      signal: controller.signal,
      onUpdate: applyPayload,
    })
      .then((data) => {
        applyPayload(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof RouteFetchError) {
          setDbUnavailable(err.dbUnavailable);
          setError(err.message);
        } else {
          setDbUnavailable(false);
          setError("Unable to load channel.");
        }
        setChannel(null);
        setLoadedSlug(slug);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [slug, reloadTick]);

  useEffect(() => {
    const unsubCreated = subscribeBlockCreatedEvent((detail) => {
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

    const unsubVault = subscribeVaultMutation((event) => {
      if (event.kind === "block-created") return;
      if (
        (event.kind === "channel-deleted" || event.kind === "mirror-removed") &&
        ((event.channelId && event.channelId === channel?.id) ||
          (event.channelSlug && event.channelSlug === slug))
      ) {
        router.push("/");
        return;
      }
      if (
        event.kind === "block-updated" ||
        event.kind === "block-deleted" ||
        event.kind === "connection-changed" ||
        event.kind === "channel-updated" ||
        event.kind === "sync-completed"
      ) {
        loadChannel();
      }
    });

    return () => {
      unsubCreated();
      unsubVault();
    };
  }, [channel?.id, loadChannel, router, slug]);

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

  const connectionsBatch = useInfiniteScrollBatch(
    connections.length,
    DEFAULT_GRID_PAGE_SIZE,
    `${slug}|${sortMode}|${viewMode}|${reloadTick}`,
    viewMode !== "present" && !loading
  );

  const visibleConnections = useMemo(
    () => connections.slice(0, connectionsBatch.visibleCount),
    [connections, connectionsBatch.visibleCount]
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

  const handleBlockAdded = useCallback(
    (
      conn: ConnectionWithBlock,
      options?: { skipCacheInvalidation?: boolean }
    ) => {
      if (!options?.skipCacheInvalidation) {
        emitVaultMutation({
          kind: "block-created",
          channelId: conn.channelId,
          channelSlug: slug,
          blockId: conn.blockId,
        });
      }
      setChannel((prev) => {
        if (!prev) return prev;
        if (
          prev.connections.some(
            (existing) => existing.connectionId === conn.connectionId
          )
        ) {
          return prev;
        }
        const next = {
          ...prev,
          blockCount: prev.blockCount + 1,
          connections: [conn, ...prev.connections],
        };
        setCachedRoute(channelRouteKey(slug), { channel: next });
        return next;
      });
    },
    [slug]
  );

  const isOwnChannel = channel?.isOwnChannel !== false;
  const connectionsRef = useRef<ConnectionWithBlock[]>(connections);
  const channelRef = useRef<ChannelDetail | null>(channel);
  const draggedConnectionIdRef = useRef<string | null>(draggedConnectionId);
  const dragOverConnectionIdRef = useRef<string | null>(dragOverConnectionId);

  useEffect(() => {
    connectionsRef.current = connections;
    channelRef.current = channel;
  }, [connections, channel]);

  useEffect(() => {
    draggedConnectionIdRef.current = draggedConnectionId;
    dragOverConnectionIdRef.current = dragOverConnectionId;
  }, [draggedConnectionId, dragOverConnectionId]);

  const handleDisconnect = useCallback(
    async (connectionId: string) => {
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
        const payload = (await res.json().catch(() => ({}))) as {
          arenaSync?: ArenaSyncFeedback;
        };
        emitArenaSyncToast(payload.arenaSync);
        const disconnectedBlockId =
          connectionsRef.current.find((c) => c.connectionId === connectionId)
            ?.blockId ?? null;
        emitVaultMutation({
          kind: "connection-changed",
          channelId: channelRef.current?.id ?? null,
          channelSlug: slug,
          blockId: disconnectedBlockId,
        });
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
    },
    [authenticated, isOwnChannel, promptSignIn, slug]
  );

  const handleTogglePin = useCallback(
    async (conn: ConnectionWithBlock) => {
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
        emitVaultMutation({
          kind: "connection-changed",
          channelId: conn.channelId,
          channelSlug: slug,
          blockId: conn.blockId,
        });
        loadChannel();
      }
    },
    [authenticated, isOwnChannel, loadChannel, promptSignIn, slug]
  );

  const handleCardTogglePin = useCallback(
    (connectionId: string) => {
      const match = connectionsRef.current.find(
        (c) => c.connectionId === connectionId
      );
      if (match) {
        void handleTogglePin(match);
      }
    },
    [handleTogglePin]
  );

  const handleCardDisconnect = useCallback(
    (connectionId: string) => {
      void handleDisconnect(connectionId);
    },
    [handleDisconnect]
  );

  const handleReorderDrop = useCallback(
    async (targetConnectionId: string) => {
      const currentDraggedId = draggedConnectionIdRef.current;
      const currentChannel = channelRef.current;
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
        !currentChannel ||
        !currentDraggedId ||
        currentDraggedId === targetConnectionId
      ) {
        setDraggedConnectionId(null);
        setDragOverConnectionId(null);
        return;
      }

      const list = [...currentChannel.connections];
      const fromIndex = list.findIndex(
        (c) => c.connectionId === currentDraggedId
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

      setChannel({ ...currentChannel, connections: list });
      setDraggedConnectionId(null);
      setDragOverConnectionId(null);

      try {
        const res = await fetch("/api/connections", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionId: moved.connectionId,
            position: newPosition,
          }),
        });
        if (!res.ok) {
          loadChannel();
          return;
        }
        setCachedRoute(channelRouteKey(slug), {
          channel: { ...currentChannel, connections: list },
        });
      } catch {
        loadChannel();
      }
    },
    [authenticated, isOwnChannel, loadChannel, promptSignIn, slug, sortMode]
  );

  const handleCardDragStart = useCallback(
    (e: React.DragEvent, connectionId: string) => {
      if (!isOwnChannel || sortMode !== "manual") return;
      e.dataTransfer.effectAllowed = "move";
      draggedConnectionIdRef.current = connectionId;
      setDraggedConnectionId(connectionId);
    },
    [isOwnChannel, sortMode]
  );

  const handleCardDragOver = useCallback(
    (e: React.DragEvent, connectionId: string) => {
      if (
        isOwnChannel &&
        sortMode === "manual" &&
        draggedConnectionIdRef.current
      ) {
        e.preventDefault();
        if (dragOverConnectionIdRef.current !== connectionId) {
          dragOverConnectionIdRef.current = connectionId;
          setDragOverConnectionId(connectionId);
        }
      }
    },
    [isOwnChannel, sortMode]
  );

  const handleCardDragLeave = useCallback((connectionId: string) => {
    if (dragOverConnectionIdRef.current === connectionId) {
      dragOverConnectionIdRef.current = null;
      setDragOverConnectionId(null);
    }
  }, []);

  const handleCardDrop = useCallback(
    (e: React.DragEvent, connectionId: string) => {
      if (
        isOwnChannel &&
        sortMode === "manual" &&
        draggedConnectionIdRef.current
      ) {
        e.preventDefault();
        e.stopPropagation();
        void handleReorderDrop(connectionId);
      }
    },
    [handleReorderDrop, isOwnChannel, sortMode]
  );

  const dismissUploadToast = useCallback(() => {
    if (uploadToastTimerRef.current !== null) {
      window.clearTimeout(uploadToastTimerRef.current);
      uploadToastTimerRef.current = null;
    }
    setUploadToast(null);
  }, []);

  // Guarantee the full-screen drop veil never gets stuck on drop/dragend/blur
  useEffect(() => {
    const resetDragState = () => {
      dragDepthRef.current = 0;
      setIsFileDragging(false);
    };
    window.addEventListener("drop", resetDragState);
    window.addEventListener("dragend", resetDragState);
    window.addEventListener("blur", resetDragState);
    return () => {
      window.removeEventListener("drop", resetDragState);
      window.removeEventListener("dragend", resetDragState);
      window.removeEventListener("blur", resetDragState);
      if (uploadToastTimerRef.current !== null) {
        window.clearTimeout(uploadToastTimerRef.current);
        uploadToastTimerRef.current = null;
      }
    };
  }, []);

  const handleUploadFiles = useCallback(
    async (files: FileList | File[]) => {
      dragDepthRef.current = 0;
      setIsFileDragging(false);

      const currentChannel = channelRef.current;
      const droppedFiles = Array.from(files);
      if (!isOwnChannel || droppedFiles.length === 0 || !currentChannel) {
        return;
      }

      if (!authenticated) {
        promptSignIn("upload files to this channel");
        return;
      }

      if (uploadToastTimerRef.current !== null) {
        window.clearTimeout(uploadToastTimerRef.current);
        uploadToastTimerRef.current = null;
      }

      const total = droppedFiles.length;
      setUploadToast({
        active: true,
        total,
        completed: 0,
        failed: 0,
        currentFileName: droppedFiles[0]?.name ?? null,
        errorMessage: null,
      });

      let completedCount = 0;
      let failedCount = 0;
      let firstError: string | null = null;
      let lastArenaSync: ArenaSyncFeedback | null = null;
      let authRequired = false;

      await runBoundedQueue(
        droppedFiles,
        DEFAULT_UPLOAD_CONCURRENCY,
        async (file) => {
          const validationError = validateUploadFile(file);
          if (validationError) {
            failedCount += 1;
            if (!firstError) firstError = validationError;
            setUploadToast((prev) =>
              prev
                ? {
                    ...prev,
                    failed: failedCount,
                    currentFileName: file.name,
                    errorMessage: firstError,
                  }
                : prev
            );
            return;
          }

          const formData = new FormData();
          formData.append("file", file);
          formData.append("channelId", currentChannel.id);

          try {
            const res = await fetch("/api/blocks", {
              method: "POST",
              body: formData,
            });
            if (res.status === 401) {
              authRequired = true;
              failedCount += 1;
              return;
            }
            const parsed = await parseApiJsonSafe<{
              connection?: ConnectionWithBlock;
              arenaSync?: ArenaSyncFeedback;
              error?: string;
            }>(res);
            if (parsed.ok && parsed.data?.connection) {
              completedCount += 1;
              if (parsed.data.arenaSync) {
                lastArenaSync = parsed.data.arenaSync;
              }
              handleBlockAdded(parsed.data.connection, {
                skipCacheInvalidation: true,
              });
              setUploadToast((prev) =>
                prev
                  ? {
                      ...prev,
                      completed: completedCount,
                      currentFileName: file.name,
                    }
                  : prev
              );
            } else {
              failedCount += 1;
              if (!firstError) {
                firstError =
                  parsed.error ?? `Failed to upload ${file.name}.`;
              }
              setUploadToast((prev) =>
                prev
                  ? {
                      ...prev,
                      failed: failedCount,
                      currentFileName: file.name,
                      errorMessage: firstError,
                    }
                  : prev
              );
            }
          } catch {
            failedCount += 1;
            if (!firstError) {
              firstError = `Network error uploading ${file.name}.`;
            }
            setUploadToast((prev) =>
              prev
                ? {
                    ...prev,
                    failed: failedCount,
                    currentFileName: file.name,
                    errorMessage: firstError,
                  }
                : prev
            );
          }
        }
      );

      if (authRequired) {
        setUploadToast(null);
        promptSignIn("upload files to this channel");
        return;
      }

      if (completedCount > 0) {
        invalidateRouteCache("/api/channels");
        invalidateRouteCache("/api/feed");
        invalidateRouteCache("/api/blocks");
        invalidateRouteCache("/api/users");
        emitArenaSyncToast(lastArenaSync);
      }

      setUploadToast({
        active: false,
        total,
        completed: completedCount,
        failed: failedCount,
        currentFileName: null,
        errorMessage: firstError,
      });

      if (failedCount === 0 && completedCount > 0) {
        uploadToastTimerRef.current = window.setTimeout(() => {
          uploadToastTimerRef.current = null;
          setUploadToast(null);
        }, 2200);
      }
    },
    [authenticated, handleBlockAdded, isOwnChannel, promptSignIn]
  );

  // Full-channel drag-and-drop file upload handlers (zero 60Hz setState in dragover)
  const handleCanvasDragEnter = (e: React.DragEvent) => {
    if (!isOwnChannel || !hasDraggedFiles(e.dataTransfer)) return;
    dragDepthRef.current += 1;
    if (dragDepthRef.current === 1) {
      setIsFileDragging(true);
    }
  };

  const handleCanvasDragOver = (e: React.DragEvent) => {
    if (!isOwnChannel || !hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleCanvasDragLeave = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsFileDragging(false);
    }
  };

  const handleCanvasDrop = (e: React.DragEvent) => {
    dragDepthRef.current = 0;
    setIsFileDragging(false);
    if (
      !isOwnChannel ||
      !e.dataTransfer.files ||
      e.dataTransfer.files.length === 0 ||
      !channel
    ) {
      return;
    }
    e.preventDefault();
    void handleUploadFiles(e.dataTransfer.files);
  };

  return (
    <div
      className="relative min-h-screen bg-arena-bg text-arena-fg"
      onDragEnter={handleCanvasDragEnter}
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={handleCanvasDrop}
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
              PNG, JPEG, WebP, GIF, AVIF, HEIC, SVG, PDF, MP4, WebM, MOV, MP3, M4A, WAV, OGG, FLAC, TXT, Markdown
            </p>
          </div>
        </div>
      )}

      <UploadProgressToast state={uploadToast} onDismiss={dismissUploadToast} />

      <main className="arena-page-shell max-[520px]:pb-[86px]">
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
                invalidateRouteCache(channelRouteKey(slug));
                invalidateRouteCache("/api/channels");
                invalidateRouteCache("/api/feed");
                invalidateRouteCache("/api/users");
                invalidateRouteCache("/api/sync/status");
                invalidateRouteCache("/api/sync/quota");
                router.push("/");
              }}
            />

            {/* VIEW 1: GRID */}
            {viewMode === "grid" && (
              <section className="pt-8" aria-label="Channel block grid">
                <div className="arena-block-grid">
                  {isOwnChannel && (
                    <AddBlockCard
                      channelId={channel.id}
                      onBlockAdded={handleBlockAdded}
                      onUploadFiles={(files) => void handleUploadFiles(files)}
                    />
                  )}

                  {visibleConnections.map((conn, idx) => (
                    <BlockCard
                      key={conn.connectionId}
                      connectionId={conn.connectionId}
                      block={conn.block}
                      connectedAt={conn.connectedAt}
                      priority={idx < 4}
                      isPinned={conn.isPinned}
                      draggable={isOwnChannel && sortMode === "manual"}
                      isDragTarget={dragOverConnectionId === conn.connectionId}
                      onOpen={handleOpenBlock}
                      onTogglePin={
                        isOwnChannel ? handleCardTogglePin : undefined
                      }
                      onDisconnect={
                        isOwnChannel ? handleCardDisconnect : undefined
                      }
                      onConnectionsChanged={loadChannel}
                      onDragStart={handleCardDragStart}
                      onDragOver={handleCardDragOver}
                      onDragLeave={handleCardDragLeave}
                      onDrop={handleCardDrop}
                    />
                  ))}
                </div>

                {connectionsBatch.hasMore && (
                  <InfiniteScrollSentinel
                    className="mt-6"
                    onIntersect={connectionsBatch.loadMore}
                    triggerKey={connectionsBatch.visibleCount}
                  />
                )}
              </section>
            )}

            {/* VIEW 2: TABLE */}
            {viewMode === "table" && (
              <div className="space-y-6">
                <ChannelTableView
                  connections={visibleConnections}
                  readOnly={!isOwnChannel}
                  onOpenBlock={(b) => handleOpenBlock(b)}
                  onTogglePin={(conn) => void handleTogglePin(conn)}
                  onDisconnect={(connectionId) =>
                    void handleDisconnect(connectionId)
                  }
                  onConnectionsChanged={loadChannel}
                />
                {connectionsBatch.hasMore && (
                  <InfiniteScrollSentinel
                    onIntersect={connectionsBatch.loadMore}
                    triggerKey={connectionsBatch.visibleCount}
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
