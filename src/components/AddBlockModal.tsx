"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  FileText,
  Image as ImageIcon,
  Link2,
  Plus,
  Search,
  Upload,
  X,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import {
  useDismissFloatingLayersOnOpen,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import {
  backdropVariants,
  glassModalVariants,
  sheetBottomVariants,
} from "@/lib/motion";
import { seedBlockPreviews } from "@/lib/block-cache";
import {
  dispatchBlockCreatedEvent,
  orderOwnedChannelsForPicker,
  resolveCurrentOwnedChannel,
  type BlockCreatedEventDetail,
} from "@/lib/create-flow";
import { classifySmartBlockInput } from "@/lib/feed-grouping";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaSyncFeedback,
  BlockSummary,
  ChannelSummary,
  ConnectionWithBlock,
} from "@/lib/types";
import {
  ACCEPTED_UPLOAD_FILE_TYPES,
  DEFAULT_UPLOAD_CONCURRENCY,
  parseApiJsonSafe,
  runBoundedQueue,
  streamUploadFileWithProgress,
  validateUploadFile,
} from "@/lib/upload-queue";
import {
  dismissUploadToast,
  publishUploadToast,
  scheduleUploadToastDismiss,
} from "@/lib/upload-toast";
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

interface QueuedFile {
  id: string;
  file: File;
  previewUrl: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface AddBlockModalProps {
  open: boolean;
  onClose: () => void;
  defaultChannelId?: string | null;
  onCreated?: (detail: BlockCreatedEventDetail) => void;
}

export function AddBlockModal({
  open,
  onClose,
  defaultChannelId = null,
  onCreated,
}: AddBlockModalProps) {
  const pathname = usePathname();
  const { authenticated, promptSignIn } = useAuth();

  const [inputValue, setInputValue] = useState("");
  const [title, setTitle] = useState("");
  const [showTitleField, setShowTitleField] = useState(false);
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);

  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [currentChannelId, setCurrentChannelId] = useState<string | null>(null);
  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
  const [channelQuery, setChannelQuery] = useState("");
  const [newChannelVisibility, setNewChannelVisibility] =
    useState<ChannelVisibility>("closed");
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [vaultRevision, setVaultRevision] = useState(0);
  const [prevOpen, setPrevOpen] = useState(open);

  const [submitting, setSubmitting] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const queuedFilesRef = useRef<QueuedFile[]>([]);
  const lastAutoSelectSessionRef = useRef<string | null>(null);
  const [isMobileSheet, setIsMobileSheet] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setVaultRevision(0);
    }
  }

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 520px)");
    const sync = () => setIsMobileSheet(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    queuedFilesRef.current = queuedFiles;
  }, [queuedFiles]);

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      for (const item of queuedFilesRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const clearQueuedFiles = useCallback(() => {
    setQueuedFiles((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const handleClose = useCallback(() => {
    if (submitting) return;
    setError(null);
    onClose();
  }, [onClose, submitting]);

  useModalAccessibility({
    containerRef: dialogRef,
    open,
    onClose: handleClose,
  });

  useEffect(() => {
    if (!open) return;
    return subscribeVaultMutation((event) => {
      if (
        event.kind === "channel-created" ||
        event.kind === "channel-updated" ||
        event.kind === "channel-deleted" ||
        event.kind === "mirror-removed" ||
        event.kind === "sync-completed"
      ) {
        setVaultRevision((n) => n + 1);
      }
    });
  }, [open]);

  // Load owned channels whenever the modal opens and auto-select current route's channel
  useEffect(() => {
    if (!open) {
      lastAutoSelectSessionRef.current = null;
      return;
    }
    let cancelled = false;
    const sessionKey = `${open}:${pathname}:${defaultChannelId ?? ""}`;

    fetch("/api/channels", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { channels?: ChannelSummary[]; error?: string } | null) => {
        if (cancelled) return;
        const allChannels = data?.channels ?? [];
        const explicitMatch = defaultChannelId
          ? allChannels.find((ch) => ch.id === defaultChannelId) ?? null
          : null;
        const currentMatch =
          explicitMatch ?? resolveCurrentOwnedChannel(pathname, allChannels);
        const ordered = orderOwnedChannelsForPicker(
          allChannels,
          currentMatch?.id ?? null
        );
        const isNewSession = lastAutoSelectSessionRef.current !== sessionKey;
        lastAutoSelectSessionRef.current = sessionKey;

        setChannels(ordered);
        setCurrentChannelId(currentMatch?.id ?? null);
        setSelectedChannelIds((prev) => {
          if (!isNewSession && vaultRevision > 0) {
            const validIds = new Set(ordered.map((c) => c.id));
            return prev.filter((id) => validIds.has(id));
          }
          return currentMatch ? [currentMatch.id] : [];
        });
        setChannelsLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setChannelsLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, pathname, defaultChannelId, vaultRevision]);

  const detected = useMemo(
    () => classifySmartBlockInput(inputValue),
    [inputValue]
  );

  const selectedSet = useMemo(
    () => new Set(selectedChannelIds),
    [selectedChannelIds]
  );

  const filteredChannels = useMemo(() => {
    const q = channelQuery.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) || ch.slug.toLowerCase().includes(q)
    );
  }, [channels, channelQuery]);

  const trimmedChannelQuery = channelQuery.trim();
  const exactChannelMatch = useMemo(() => {
    if (!trimmedChannelQuery) return false;
    const lower = trimmedChannelQuery.toLowerCase();
    return channels.some((ch) => ch.title.trim().toLowerCase() === lower);
  }, [channels, trimmedChannelQuery]);

  const enqueueFiles = useCallback((files: FileList | File[]) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;

    const created: QueuedFile[] = incoming.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}-${file.size}`,
      file,
      previewUrl: file.type.startsWith("image/")
        ? URL.createObjectURL(file)
        : null,
    }));

    setQueuedFiles((prev) => [...prev, ...created]);
    setError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const removeQueuedFile = useCallback((id: string) => {
    setQueuedFiles((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const toggleChannelSelection = useCallback((channelId: string) => {
    setSelectedChannelIds((prev) =>
      prev.includes(channelId)
        ? prev.filter((id) => id !== channelId)
        : [...prev, channelId]
    );
  }, []);

  const handleCreateChannelInline = async () => {
    if (!trimmedChannelQuery || creatingChannel) return;
    if (!authenticated) {
      handleClose();
      promptSignIn("create a new channel");
      return;
    }

    setCreatingChannel(true);
    setError(null);
    try {
      const res = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmedChannelQuery,
          visibility: newChannelVisibility,
        }),
      });
      if (res.status === 401) {
        handleClose();
        promptSignIn("create a new channel");
        return;
      }
      const data = (await res.json()) as {
        channel?: ChannelSummary;
        error?: string;
      };
      if (!res.ok || !data.channel) {
        setError(data.error ?? "Failed to create channel.");
        return;
      }

      const createdChannel: ChannelSummary = {
        ...data.channel,
        isOwnChannel: true,
      };
      setChannels((prev) =>
        orderOwnedChannelsForPicker(
          [createdChannel, ...prev.filter((c) => c.id !== createdChannel.id)],
          currentChannelId
        )
      );
      setSelectedChannelIds((prev) =>
        prev.includes(createdChannel.id)
          ? prev
          : [...prev, createdChannel.id]
      );
      setChannelQuery("");
      emitVaultMutation({
        kind: "channel-created",
        channelId: createdChannel.id,
        channelSlug: createdChannel.slug,
      });
    } catch {
      setError("Network error while creating channel.");
    } finally {
      setCreatingChannel(false);
    }
  };

  const connectExtraChannels = async (
    blockId: string,
    extraChannelIds: string[]
  ): Promise<string[]> => {
    if (extraChannelIds.length === 0) return [];
    const failures: string[] = [];
    await Promise.all(
      extraChannelIds.map(async (channelId) => {
        const chTitle =
          channels.find((c) => c.id === channelId)?.title ?? "extra channel";
        try {
          const res = await fetch("/api/connections", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channelId, blockId }),
          });
          const parsed = await parseApiJsonSafe<{
            arenaSync?: ArenaSyncFeedback;
            error?: string;
          }>(res);
          if (res.ok && parsed.ok) {
            emitArenaSyncToast(parsed.data?.arenaSync);
          } else {
            failures.push(
              parsed.error
                ? `failed to connect to ${chTitle}: ${parsed.error}`
                : `failed to connect to ${chTitle} (HTTP ${res.status})`
            );
          }
        } catch {
          failures.push(`network error connecting to ${chTitle}`);
        }
      })
    );
    return failures;
  };

  const hasContent = queuedFiles.length > 0 || detected.kind !== "empty";

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!hasContent || submitting) return;

    if (!authenticated) {
      handleClose();
      promptSignIn("add a block");
      return;
    }

    setError(null);
    setSubmitting(true);

    const primaryChannelId = selectedChannelIds[0] ?? null;
    const extraChannelIds = selectedChannelIds.slice(1);
    const createdEvents: BlockCreatedEventDetail[] = [];
    const succeededFileIds = new Set<string>();
    let firstFileError: string | null = null;
    let partialConnectWarning: string | null = null;
    let lastArenaSync: ArenaSyncFeedback | null = null;
    let authRequired = false;

    try {
      // 1. Upload queued files/photos concurrently (up to 3 at a time)
      if (queuedFiles.length > 0) {
        const snapshot = [...queuedFiles];
        const totalBytes = snapshot.reduce(
          (sum, item) => sum + Math.max(0, item.file.size),
          0
        );
        const bytesLoadedById = new Map<string, number>();
        const sumLoaded = () => {
          let sum = 0;
          for (const v of bytesLoadedById.values()) sum += v;
          return sum;
        };
        let lastToastEmitAt = 0;
        let settledCount = 0;
        let completedFiles = 0;
        let failedFiles = 0;
        setStatusLabel(
          snapshot.length === 1
            ? `Uploading ${snapshot[0].file.name}...`
            : `Uploading 1 of ${snapshot.length}...`
        );
        publishUploadToast({
          active: true,
          total: snapshot.length,
          completed: 0,
          failed: 0,
          bytesLoaded: 0,
          bytesTotal: totalBytes,
          currentFileName: snapshot[0]?.file.name ?? null,
          errorMessage: null,
        });

        const queueResults = await runBoundedQueue(
          snapshot,
          DEFAULT_UPLOAD_CONCURRENCY,
          async (item) => {
            const validationError = validateUploadFile(item.file);
            if (validationError) {
              settledCount += 1;
              failedFiles += 1;
              bytesLoadedById.set(item.id, Math.max(0, item.file.size));
              if (!firstFileError) firstFileError = validationError;
              publishUploadToast((prev) =>
                prev
                  ? {
                      ...prev,
                      failed: failedFiles,
                      bytesLoaded: sumLoaded(),
                      bytesTotal: totalBytes,
                      currentFileName: item.file.name,
                      errorMessage: firstFileError,
                    }
                  : prev
              );
              return;
            }

            const explicitTitle =
              snapshot.length === 1 &&
              detected.kind === "empty" &&
              title.trim()
                ? title.trim()
                : null;

            try {
              const parsed = await streamUploadFileWithProgress<{
                block?: BlockSummary;
                connection?: ConnectionWithBlock;
                arenaSync?: ArenaSyncFeedback;
                error?: string;
              }>({
                file: item.file,
                channelId: primaryChannelId,
                title: explicitTitle,
                onProgress: (loaded) => {
                  bytesLoadedById.set(item.id, loaded);
                  const now = Date.now();
                  if (now - lastToastEmitAt >= 90) {
                    lastToastEmitAt = now;
                    const loadedTotal = sumLoaded();
                    if (totalBytes > 0) {
                      const pct = Math.min(
                        96,
                        Math.round((loadedTotal / totalBytes) * 96)
                      );
                      setStatusLabel(
                        snapshot.length === 1
                          ? `Uploading ${item.file.name} · ${pct}%`
                          : `Uploading ${Math.min(settledCount + 1, snapshot.length)} of ${snapshot.length} · ${pct}%`
                      );
                    }
                    publishUploadToast((prev) =>
                      prev
                        ? {
                            ...prev,
                            bytesLoaded: loadedTotal,
                            bytesTotal: totalBytes,
                            currentFileName: item.file.name,
                          }
                        : prev
                    );
                  }
                },
              });
              if (parsed.status === 401) {
                authRequired = true;
                failedFiles += 1;
                return;
              }
              if (!parsed.ok || !parsed.data?.block) {
                failedFiles += 1;
                bytesLoadedById.set(item.id, Math.max(0, item.file.size));
                if (!firstFileError) {
                  firstFileError =
                    parsed.error ?? `Failed to upload ${item.file.name}.`;
                }
                publishUploadToast((prev) =>
                  prev
                    ? {
                        ...prev,
                        failed: failedFiles,
                        bytesLoaded: sumLoaded(),
                        bytesTotal: totalBytes,
                        currentFileName: item.file.name,
                        errorMessage: firstFileError,
                      }
                    : prev
                );
                return;
              }

              const createdBlock = parsed.data.block;
              if (parsed.data.arenaSync) {
                lastArenaSync = parsed.data.arenaSync;
              }
              // Record upload success immediately so extra-channel errors never re-queue or duplicate the file
              succeededFileIds.add(item.id);
              completedFiles += 1;
              bytesLoadedById.set(item.id, Math.max(0, item.file.size));
              seedBlockPreviews([createdBlock]);
              const detail: BlockCreatedEventDetail = {
                block: createdBlock,
                connection: parsed.data.connection ?? null,
                channelIds: [...selectedChannelIds],
              };
              createdEvents.push(detail);

              publishUploadToast((prev) =>
                prev
                  ? {
                      ...prev,
                      completed: completedFiles,
                      bytesLoaded: sumLoaded(),
                      bytesTotal: totalBytes,
                      currentFileName: item.file.name,
                    }
                  : prev
              );

              if (extraChannelIds.length > 0) {
                try {
                  const extraFailures = await connectExtraChannels(
                    createdBlock.id,
                    extraChannelIds
                  );
                  if (extraFailures.length > 0 && !partialConnectWarning) {
                    partialConnectWarning = `Uploaded ${item.file.name}, but ${extraFailures[0]}.`;
                  }
                } catch {
                  if (!partialConnectWarning) {
                    partialConnectWarning = `Uploaded ${item.file.name}, but failed to connect to some extra channels.`;
                  }
                }
              }
            } catch {
              failedFiles += 1;
              bytesLoadedById.set(item.id, Math.max(0, item.file.size));
              if (!firstFileError) {
                firstFileError = `Network error uploading ${item.file.name}.`;
              }
              publishUploadToast((prev) =>
                prev
                  ? {
                      ...prev,
                      failed: failedFiles,
                      bytesLoaded: sumLoaded(),
                      bytesTotal: totalBytes,
                      currentFileName: item.file.name,
                      errorMessage: firstFileError,
                    }
                  : prev
              );
            } finally {
              settledCount += 1;
              if (snapshot.length > 1) {
                setStatusLabel(
                  `Uploading ${Math.min(settledCount + 1, snapshot.length)} of ${snapshot.length}...`
                );
              }
            }
          }
        );

        for (const entry of queueResults) {
          if (!entry.ok) {
            failedFiles += 1;
            if (!firstFileError) {
              firstFileError =
                entry.error instanceof Error
                  ? entry.error.message
                  : "Unexpected error while uploading file.";
            }
          }
        }

        if (authRequired) {
          dismissUploadToast();
          handleClose();
          promptSignIn("upload files");
          return;
        }

        publishUploadToast({
          active: false,
          total: snapshot.length,
          completed: completedFiles,
          failed: failedFiles,
          currentFileName: null,
          errorMessage: firstFileError,
        });
        if (failedFiles === 0 && completedFiles > 0) {
          scheduleUploadToastDismiss(2200);
        }

        if (succeededFileIds.size > 0) {
          setQueuedFiles((prev) =>
            prev.filter((item) => {
              if (succeededFileIds.has(item.id)) {
                if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
                return false;
              }
              return true;
            })
          );
        }
      }

      // 2. Submit smart URL or text note if present
      let textOrUrlError: string | null = null;
      if (detected.kind !== "empty") {
        setStatusLabel(
          detected.kind === "url" ? "Scraping & mirroring..." : "Adding note..."
        );

        const payload =
          detected.kind === "url"
            ? {
                kind: "url" as const,
                url: detected.url,
                title: title.trim() || null,
                channelId: primaryChannelId,
              }
            : {
                kind: "text" as const,
                title: title.trim() || null,
                contentMd: detected.contentMd,
                channelId: primaryChannelId,
              };

        const res = await fetch("/api/blocks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.status === 401) {
          handleClose();
          promptSignIn("add a block");
          return;
        }
        const parsed = await parseApiJsonSafe<{
          block?: BlockSummary;
          connection?: ConnectionWithBlock;
          arenaSync?: ArenaSyncFeedback;
          error?: string;
        }>(res);
        if (!parsed.ok || !parsed.data?.block) {
          textOrUrlError = parsed.error ?? "Failed to create block.";
        } else {
          const createdBlock = parsed.data.block;
          if (parsed.data.arenaSync) {
            lastArenaSync = parsed.data.arenaSync;
          }
          seedBlockPreviews([createdBlock]);
          const detail: BlockCreatedEventDetail = {
            block: createdBlock,
            connection: parsed.data.connection ?? null,
            channelIds: [...selectedChannelIds],
          };
          createdEvents.push(detail);
          setInputValue("");
          setTitle("");
          setShowTitleField(false);

          if (extraChannelIds.length > 0) {
            try {
              const extraFailures = await connectExtraChannels(
                createdBlock.id,
                extraChannelIds
              );
              if (extraFailures.length > 0 && !partialConnectWarning) {
                partialConnectWarning = `Block saved, but ${extraFailures[0]}.`;
              }
            } catch {
              if (!partialConnectWarning) {
                partialConnectWarning =
                  "Block saved, but failed to connect to some extra channels.";
              }
            }
          }
        }
      }

      for (const detail of createdEvents) {
        dispatchBlockCreatedEvent(detail);
        onCreated?.(detail);
      }

      if (createdEvents.length > 0) {
        emitArenaSyncToast(lastArenaSync);
        emitVaultMutation({
          kind: "block-created",
          channelId: primaryChannelId,
          blockIds: createdEvents.map((ev) => ev.block.id),
        });
      }

      const finalError =
        firstFileError ?? textOrUrlError ?? partialConnectWarning;
      if (finalError) {
        setError(finalError);
        return;
      }

      setInputValue("");
      setTitle("");
      setShowTitleField(false);
      setChannelQuery("");
      clearQueuedFiles();
      onClose();
    } catch {
      setError("Network error while saving block.");
    } finally {
      setSubmitting(false);
      setStatusLabel(null);
    }
  };

  // Visibility handled by AnimatePresence for snappy iOS spring exits

  const primarySelectedChannel =
    selectedChannelIds.length === 1
      ? channels.find((ch) => ch.id === selectedChannelIds[0]) ?? null
      : null;

  const submitButtonLabel = (() => {
    if (submitting) return statusLabel ?? "Saving...";
    const itemNoun =
      queuedFiles.length > 0 && detected.kind === "empty"
        ? queuedFiles.length === 1
          ? "file"
          : `${queuedFiles.length} files`
        : queuedFiles.length > 0 && detected.kind !== "empty"
          ? `${queuedFiles.length + 1} blocks`
          : detected.kind === "url"
            ? "link"
            : detected.kind === "text"
              ? "note"
              : "block";

    if (selectedChannelIds.length === 0) {
      return `Save standalone ${itemNoun}`;
    }
    if (primarySelectedChannel) {
      return `Add ${itemNoun} to ${primarySelectedChannel.title}`;
    }
    return `Add ${itemNoun} to ${selectedChannelIds.length} channels`;
  })();

  const isClient = useIsClient();
  useDismissFloatingLayersOnOpen(open);

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="add-block-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-block-modal-title"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-modal-backdrop fixed inset-0 z-[60] flex items-end justify-center p-0 min-[521px]:items-center min-[521px]:p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) handleClose();
          }}
        >
          <LiquidGlassSurface
            ref={dialogRef}
            variant="modal"
            specularSheen
            variants={isMobileSheet ? sheetBottomVariants : glassModalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                setIsDragOver(true);
              }
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(e) => {
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                e.preventDefault();
                setIsDragOver(false);
                enqueueFiles(e.dataTransfer.files);
              } else {
                setIsDragOver(false);
              }
            }}
            className={cn(
              "flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden min-[521px]:rounded-2xl",
              "max-[520px]:rounded-t-2xl max-[520px]:border-x-0 max-[520px]:border-b-0",
              isDragOver && "ring-1 ring-arena-fg"
            )}
          >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--arena-glass-border)] px-5 py-3.5">
          <div className="min-w-0">
            <h2
              id="add-block-modal-title"
              className="text-base font-medium text-arena-fg"
            >
              Add Block
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close modal"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form
          id="add-block-modal-form"
          onSubmit={handleSubmit}
          className="flex-1 space-y-5 overflow-y-auto px-5 py-4"
        >
          {/* Smart Content Section */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="add-block-content-input"
                className="text-xs font-medium text-arena-fg-secondary"
              >
                Link, note, or files
              </label>
              <button
                type="button"
                onClick={() => setShowTitleField((prev) => !prev)}
                className="cursor-pointer whitespace-nowrap text-xs text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                {showTitleField ? "Hide title" : "+ Title"}
              </button>
            </div>

            {showTitleField && (
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Optional title..."
                aria-label="Optional block title"
                className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
              />
            )}

            <textarea
              ref={textareaRef}
              id="add-block-content-input"
              rows={3}
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                if (error) setError(null);
              }}
              onPaste={(e) => {
                const pastedFiles = e.clipboardData?.files;
                if (pastedFiles && pastedFiles.length > 0) {
                  e.preventDefault();
                  enqueueFiles(pastedFiles);
                }
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="Paste a URL, write a Markdown note, or paste an image..."
              className="w-full resize-y rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2.5 text-sm leading-relaxed text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
            />

            {detected.kind !== "empty" && (
              <div className="flex items-center gap-1.5 text-[11px] text-arena-fg-muted">
                {detected.kind === "url" ? (
                  <>
                    <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Detected URL — will scrape &amp; mirror preview</span>
                  </>
                ) : (
                  <>
                    <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Markdown text note</span>
                  </>
                )}
              </div>
            )}

            {/* File & Photo Picker */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_UPLOAD_FILE_TYPES}
              onChange={(e) => {
                if (e.target.files) {
                  enqueueFiles(e.target.files);
                }
              }}
              className="hidden"
            />

            <button
              type="button"
              disabled={submitting}
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                "flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-[var(--arena-radius-1)] border border-dashed border-arena-border-strong bg-arena-surface/60 px-3 py-2.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-fg hover:text-arena-fg disabled:opacity-50",
                isDragOver && "border-arena-fg bg-arena-surface text-arena-fg"
              )}
            >
              <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {isDragOver
                  ? "Drop files to attach"
                  : "Upload files or photos"}
              </span>
            </button>

            {queuedFiles.length > 0 && (
              <ul
                aria-label="Selected files"
                className="divide-y divide-arena-border rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface/40"
              >
                {queuedFiles.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2.5 px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-bg text-arena-fg-muted">
                        {item.previewUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={item.previewUrl}
                            alt={item.file.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <ImageIcon
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-arena-fg">
                          {item.file.name}
                        </p>
                        <p className="arena-mono-axis text-[11px] text-arena-fg-muted">
                          {formatBytes(item.file.size)}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeQueuedFile(item.id)}
                      aria-label={`Remove ${item.file.name}`}
                      className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[2px] text-arena-fg-muted hover:bg-arena-surface hover:text-arena-fg"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Destination Channels Picker */}
          <div className="space-y-2 border-t border-arena-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-arena-fg-secondary">
                Connect to channels
              </span>
              <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
                {selectedChannelIds.length > 0 ? (
                  <>
                    {selectedChannelIds.length} selected
                    {" · "}
                    <button
                      type="button"
                      onClick={() => setSelectedChannelIds([])}
                      className="cursor-pointer underline-offset-2 hover:text-arena-fg hover:underline"
                    >
                      Clear
                    </button>
                  </>
                ) : (
                  "Optional · standalone"
                )}
              </span>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-subtle"
                aria-hidden="true"
              />
              <input
                type="search"
                value={channelQuery}
                onChange={(e) => setChannelQuery(e.target.value)}
                placeholder="Filter channels or type a new channel name..."
                aria-label="Filter or create destination channel"
                className="min-h-[40px] w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg py-1.5 pr-3 pl-8 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
              />
            </div>

            <div
              className={cn(
                "rounded-[var(--arena-radius-1)] border border-arena-border divide-y divide-arena-border",
                filteredChannels.length > 16 && "max-h-72 overflow-y-auto"
              )}
            >
              {!channelsLoaded ? (
                <p className="px-3 py-4 text-center text-xs text-arena-fg-muted">
                  Loading channels...
                </p>
              ) : filteredChannels.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-arena-fg-muted">
                  {trimmedChannelQuery
                    ? `No channel matching "${trimmedChannelQuery}".`
                    : "No channels yet — type a name above to create one."}
                </p>
              ) : (
                filteredChannels.map((ch) => {
                  const isSelected = selectedSet.has(ch.id);
                  const isCurrent = ch.id === currentChannelId;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      onClick={() => toggleChannelSelection(ch.id)}
                      className={cn(
                        "flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2.5 px-3 py-2 text-left text-xs transition-colors",
                        isSelected
                          ? "bg-arena-surface"
                          : "bg-arena-bg hover:bg-arena-surface/60"
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={cn(
                            "flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors",
                            isSelected
                              ? "border-arena-fg bg-arena-fg text-arena-bg"
                              : "border-arena-border-strong bg-arena-bg"
                          )}
                        >
                          {isSelected && (
                            <Check className="h-3 w-3" aria-hidden="true" />
                          )}
                        </span>
                        <span
                          className={cn(
                            "shrink-0",
                            VISIBILITY_TEXT[ch.visibility]
                          )}
                        >
                          <ArenaIcon
                            name={VISIBILITY_ICON[ch.visibility]}
                            size={12}
                          />
                        </span>
                        <span
                          className={cn(
                            "truncate font-medium",
                            VISIBILITY_TEXT[ch.visibility]
                          )}
                        >
                          {ch.title}
                        </span>
                        {isCurrent && (
                          <span className="shrink-0 text-[11px] text-arena-fg-subtle">
                            · Current
                          </span>
                        )}
                      </span>
                      <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-muted">
                        {ch.blockCount}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {/* Inline Create & Connect */}
            {trimmedChannelQuery && !exactChannelMatch && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface/70 px-3 py-2">
                <div className="flex items-center gap-1 text-[11px]">
                  {(["closed", "open", "private"] as const).map((vis) => (
                    <button
                      key={vis}
                      type="button"
                      onClick={() => setNewChannelVisibility(vis)}
                      className={cn(
                        "cursor-pointer rounded-[2px] px-2 py-1 capitalize transition-colors",
                        newChannelVisibility === vis
                          ? "bg-arena-bg font-medium text-arena-fg"
                          : "text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      {vis}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={creatingChannel}
                  onClick={() => void handleCreateChannelInline()}
                  className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="max-w-[200px] truncate">
                    {creatingChannel
                      ? "Creating..."
                      : `Create "${trimmedChannelQuery}"`}
                  </span>
                </button>
              </div>
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-2 text-xs text-arena-private-fg"
            >
              {error}
            </p>
          )}
        </form>

        {/* Pinned Footer CTA Bar */}
        <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-[var(--arena-glass-border)] bg-transparent px-5 py-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] min-[521px]:pb-3.5">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="min-h-[40px] cursor-pointer whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="add-block-modal-form"
            disabled={!hasContent || submitting}
            className="min-h-[40px] max-w-[260px] cursor-pointer truncate whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitButtonLabel}
          </button>
        </div>
          </LiquidGlassSurface>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
