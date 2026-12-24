"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import Markdown from "react-markdown";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  FileText,
  Globe,
  Info,
  Maximize2,
  Paperclip,
  X,
} from "lucide-react";
import { ArenaOriginMark } from "@/components/ArenaOriginMark";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import { InlinePdfViewer } from "@/components/viewers/InlinePdfViewer";
import {
  useDismissFloatingLayersOnOpen,
  useFullscreenOverlayRegistration,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import { resolveBlockPresentation } from "@/lib/block-media";
import { formatStableDate } from "@/lib/count-utils";
import { preloadImageUrl } from "@/lib/image-decode-cache";
import { isSafeHttpUrl } from "@/lib/media-url";
import {
  glassPopoverVariants,
  lightboxCrossfadeVariants,
} from "@/lib/motion";
import type { BlockSummary, ConnectionWithBlock } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface PresentationModeProps {
  channelTitle: string;
  connections: ConnectionWithBlock[];
  initialIndex?: number;
  onExit: () => void;
  onInspectBlock: (block: BlockSummary) => void;
}

export function PresentationMode({
  channelTitle,
  connections,
  initialIndex = 0,
  onExit,
  onInspectBlock,
}: PresentationModeProps) {
  const [index, setIndex] = useState(initialIndex);
  const [showInfo, setShowInfo] = useState(true);
  const [videoReadyBlockId, setVideoReadyBlockId] = useState<string | null>(
    null
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const isClient = useIsClient();

  useDismissFloatingLayersOnOpen(true);
  useFullscreenOverlayRegistration(true, "presentation-mode");

  useModalAccessibility({
    containerRef,
    open: true,
    onClose: onExit,
    closeOnEscape: false,
  });

  const safeIndex =
    connections.length === 0
      ? 0
      : ((index % connections.length) + connections.length) % connections.length;
  const activeConnection = connections[safeIndex] ?? null;
  const activeBlock = activeConnection?.block ?? null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isInputFocused =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (isInputFocused) return;

      if (event.key === "Escape") {
        event.preventDefault();
        onExit();
        return;
      }

      if (event.key === "i" || event.key === "I") {
        event.preventDefault();
        setShowInfo((prev) => !prev);
        return;
      }

      if (connections.length === 0) return;

      if (event.key === "ArrowRight" || event.key === " ") {
        event.preventDefault();
        setIndex((prev) => (prev + 1) % connections.length);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex((prev) => (prev - 1 + connections.length) % connections.length);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [connections.length, onExit]);

  // Preload adjacent slides into the browser + decode cache so stepping is instant and smooth
  useEffect(() => {
    if (connections.length <= 1) return;
    const neighborIndices = [
      (safeIndex + 1) % connections.length,
      (safeIndex - 1 + connections.length) % connections.length,
    ];
    for (const idx of neighborIndices) {
      const neighborBlock = connections[idx]?.block;
      if (!neighborBlock) continue;
      const neighborPres = resolveBlockPresentation(neighborBlock);
      if (neighborPres.lightboxImageUrl) {
        preloadImageUrl(neighborPres.lightboxImageUrl);
      }
      if (
        neighborPres.previewImageUrl &&
        neighborPres.previewImageUrl !== neighborPres.lightboxImageUrl
      ) {
        preloadImageUrl(neighborPres.previewImageUrl);
      }
    }
  }, [connections, safeIndex]);

  const presentation = activeBlock
    ? resolveBlockPresentation(activeBlock)
    : null;
  const mediaUrl =
    presentation?.originalMediaUrl || presentation?.previewImageUrl || null;
  const previewImageUrl = presentation?.previewImageUrl || null;
  const lightboxImageUrl =
    presentation?.lightboxImageUrl || previewImageUrl || null;
  const hasDistinctPreview = Boolean(
    previewImageUrl && lightboxImageUrl && previewImageUrl !== lightboxImageUrl
  );
  const safeSourceUrl = presentation?.safeSourceUrl || null;
  const safeArenaUrl =
    activeBlock && isSafeHttpUrl(activeBlock.arenaSourceUrl)
      ? activeBlock.arenaSourceUrl
      : null;

  const effectiveType = presentation?.effectiveType ?? activeBlock?.type ?? null;
  const safeIframe = presentation?.safeIframe ?? null;
  const isVideo = Boolean(presentation?.isVideoFile && presentation?.originalMediaUrl);
  const isAudio = Boolean(presentation?.isAudioFile && presentation?.originalMediaUrl);
  const isPdf = Boolean(presentation?.isPdfFile && presentation?.originalMediaUrl);
  const isVisualImage =
    Boolean(lightboxImageUrl) &&
    effectiveType !== null &&
    (effectiveType === "Image" ||
      (effectiveType === "Media" && !safeIframe) ||
      Boolean(presentation?.isImageFile));
  const isVideoReady = Boolean(activeBlock && videoReadyBlockId === activeBlock.id);

  if (!isClient) return null;

  return createPortal(
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Presentation mode for ${channelTitle}`}
      className="fixed inset-0 z-[70] flex flex-col bg-arena-bg text-arena-fg"
    >
      {/* Minimal Top Controls */}
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-arena-border px-6 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate text-sm font-medium text-arena-fg">
            {channelTitle}
          </span>
          {connections.length > 0 && (
            <span className="arena-mono-axis shrink-0 text-xs text-arena-fg-muted">
              {safeIndex + 1} / {connections.length}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowInfo((prev) => !prev)}
            aria-pressed={showInfo}
            title="Toggle caption overlay (I)"
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border px-2.5 py-1.5 text-xs font-medium transition-colors",
              showInfo
                ? "border-arena-fg bg-arena-fg text-arena-bg"
                : "border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
            )}
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Info</span>
            <kbd className="arena-mono-axis text-[10px] opacity-70">I</kbd>
          </button>

          {activeBlock && (
            <button
              type="button"
              onClick={() => onInspectBlock(activeBlock)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Inspect</span>
            </button>
          )}

          <button
            type="button"
            onClick={onExit}
            aria-label="Exit presentation mode"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Exit</span>
            <kbd className="arena-mono-axis text-[10px] opacity-70">Esc</kbd>
          </button>
        </div>
      </header>

      {/* Main Centered Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-12 py-8">
        {!activeBlock ? (
          <div className="max-w-md rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-10 text-center">
            <p className="text-sm text-arena-fg-muted">
              No blocks in this channel yet.
            </p>
            <button
              type="button"
              onClick={onExit}
              className="mt-4 cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg"
            >
              Return to channel
            </button>
          </div>
        ) : (
          <>
            {/* Left Step Hit Target */}
            {connections.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setIndex(
                    (prev) => (prev - 1 + connections.length) % connections.length
                  )
                }
                aria-label="Previous block"
                className="absolute left-4 z-10 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg/90 text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            {/* Centered Asset Canvas — overlapping stationary cross-fade */}
            <AnimatePresence initial={false}>
              <motion.div
                key={activeBlock.id}
                variants={lightboxCrossfadeVariants}
                initial="enter"
                animate="center"
                exit="exit"
                className="absolute inset-0 flex items-center justify-center px-12 py-8"
              >
                <div className="flex h-full w-full max-w-5xl items-center justify-center">
                  {isVideo && presentation?.originalMediaUrl ? (
                    <div className="relative flex max-h-full max-w-full items-center justify-center overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface">
                      {previewImageUrl && (
                        <div
                          aria-hidden="true"
                          className={cn(
                            "pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-[260ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                            isVideoReady ? "opacity-0" : "opacity-100"
                          )}
                        >
                          <ProgressiveBlockImage
                            src={previewImageUrl}
                            alt=""
                            priority
                            className="max-h-full max-w-full object-contain"
                          />
                        </div>
                      )}
                      <video
                        key={activeBlock.id}
                        src={presentation.originalMediaUrl}
                        poster={previewImageUrl ?? undefined}
                        controls
                        onLoadedData={() => setVideoReadyBlockId(activeBlock.id)}
                        onCanPlay={() => setVideoReadyBlockId(activeBlock.id)}
                        onError={() => setVideoReadyBlockId(activeBlock.id)}
                        className={cn(
                          "relative z-[1] max-h-full max-w-full transition-opacity duration-[240ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                          isVideoReady ? "opacity-100" : "opacity-0"
                        )}
                      />
                    </div>
                  ) : isAudio && presentation?.originalMediaUrl ? (
                    <div className="w-full max-w-lg rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-8 text-center">
                      <p className="text-xs uppercase tracking-wider text-arena-fg-muted">
                        Audio Attachment
                      </p>
                      <h2 className="mt-2 text-lg font-medium text-arena-fg">
                        {presentation.displayTitle}
                      </h2>
                      <audio
                        key={activeBlock.id}
                        src={presentation.originalMediaUrl}
                        controls
                        className="mt-5 w-full"
                      />
                    </div>
                  ) : isPdf && presentation?.originalMediaUrl ? (
                    <div className="flex w-full max-w-4xl items-center justify-center">
                      <InlinePdfViewer
                        key={activeBlock.id}
                        url={presentation.originalMediaUrl}
                        title={presentation.displayTitle}
                        fileSizeBytes={activeBlock.fileSizeBytes}
                        coverImageUrl={previewImageUrl}
                        arenaUrl={
                          activeBlock.arenaBlockId
                            ? `https://www.are.na/block/${activeBlock.arenaBlockId}`
                            : null
                        }
                      />
                    </div>
                  ) : effectiveType === "Media" && safeIframe ? (
                    <div className="aspect-video w-full max-w-4xl overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg">
                      <iframe
                        key={activeBlock.id}
                        src={safeIframe.src}
                        title={safeIframe.title}
                        className="h-full w-full border-0"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowFullScreen
                        referrerPolicy="no-referrer"
                        loading="lazy"
                      />
                    </div>
                  ) : effectiveType === "Link" ? (
                    <div className="flex max-h-full w-full max-w-2xl flex-col items-center gap-5 overflow-y-auto px-2 text-center">
                      {previewImageUrl && (
                        <ProgressiveBlockImage
                          key={activeBlock.id}
                          src={lightboxImageUrl || previewImageUrl}
                          blurSrc={
                            hasDistinctPreview
                              ? previewImageUrl
                              : presentation?.lowResPreviewUrl
                          }
                          blurPreview={!hasDistinctPreview}
                          alt={
                            activeBlock.altText ||
                            presentation?.displayTitle ||
                            "Link preview"
                          }
                          width={activeBlock.width ?? undefined}
                          height={activeBlock.height ?? undefined}
                          priority
                          containerClassName="h-auto w-full"
                          className="max-h-[48dvh] max-w-full rounded-[2px] object-contain"
                        />
                      )}
                      <div className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-6 text-left">
                        <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
                          <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span className="arena-mono-axis truncate">
                            {presentation?.hostname || "Link"}
                          </span>
                        </div>
                        <h2 className="mt-2 text-lg font-medium text-arena-fg">
                          {presentation?.displayTitle}
                        </h2>
                        {presentation?.webSnippet && (
                          <p className="mt-2.5 whitespace-pre-wrap text-sm leading-relaxed text-arena-fg-secondary">
                            {presentation.webSnippet.slice(0, 600)}
                          </p>
                        )}
                        {safeSourceUrl && (
                          <a
                            href={safeSourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-4 inline-flex items-center gap-1.5 border-b border-arena-border pb-0.5 text-xs font-medium text-arena-fg hover:border-arena-fg"
                          >
                            <span>Open source</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  ) : isVisualImage && lightboxImageUrl ? (
                    <ProgressiveBlockImage
                      key={activeBlock.id}
                      src={lightboxImageUrl}
                      blurSrc={
                        hasDistinctPreview
                          ? previewImageUrl
                          : presentation?.lowResPreviewUrl
                      }
                      blurPreview={!hasDistinctPreview}
                      alt={
                        activeBlock.altText ||
                        presentation?.displayTitle ||
                        activeBlock.type
                      }
                      width={activeBlock.width ?? undefined}
                      height={activeBlock.height ?? undefined}
                      priority
                      className="max-h-full max-w-full rounded-[2px] object-contain"
                    />
                  ) : effectiveType === "Text" ? (
                    <article className="max-h-full w-full max-w-2xl overflow-y-auto rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-10">
                      {activeBlock.title && (
                        <h2 className="mb-4 text-xl font-medium tracking-tight text-arena-fg">
                          {activeBlock.title}
                        </h2>
                      )}
                      <div className="prose prose-sm max-w-none text-arena-fg">
                        <Markdown>{activeBlock.contentMd || ""}</Markdown>
                      </div>
                    </article>
                  ) : effectiveType === "Channel" && activeBlock.linkedChannel ? (
                    <div className="w-full max-w-lg rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-10 text-center">
                      <p className="text-xs uppercase tracking-wider text-arena-fg-muted">
                        Linked Channel
                      </p>
                      <h2 className="mt-2 text-2xl font-medium text-arena-fg">
                        {activeBlock.linkedChannel.title}
                      </h2>
                      <p className="arena-mono-axis mt-2 text-xs text-arena-fg-muted">
                        {activeBlock.linkedChannel.blockCount} blocks ·{" "}
                        {activeBlock.linkedChannel.visibility}
                      </p>
                      <Link
                        href={`/${encodeURIComponent(activeBlock.linkedChannel.ownerUsername)}/${encodeURIComponent(activeBlock.linkedChannel.slug)}`}
                        className="mt-6 inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                      >
                        <span>Open channel</span>
                      </Link>
                    </div>
                  ) : (
                    <div className="w-full max-w-xl rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-10 text-center">
                      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg text-arena-fg-muted">
                        {effectiveType === "Attachment" ? (
                          <Paperclip className="h-5 w-5" aria-hidden="true" />
                        ) : (
                          <FileText className="h-5 w-5" aria-hidden="true" />
                        )}
                      </div>
                      <p className="mt-4 text-xs text-arena-fg-muted">
                        {effectiveType}
                        {activeBlock.mimeType ? ` · ${activeBlock.mimeType}` : ""}
                      </p>
                      <h2 className="mt-2 text-xl font-medium text-arena-fg">
                        {presentation?.displayTitle || `Untitled ${activeBlock.type}`}
                      </h2>
                      {presentation?.webSnippet && (
                        <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-arena-fg-secondary">
                          {presentation.webSnippet.slice(0, 600)}
                        </p>
                      )}
                      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                        {mediaUrl && (
                          <a
                            href={mediaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg"
                          >
                            <span>Open local file</span>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          </a>
                        )}
                        {safeSourceUrl && (
                          <a
                            href={safeSourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg"
                          >
                            <span>Open source</span>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </motion.div>
            </AnimatePresence>

            {/* Right Step Hit Target */}
            {connections.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setIndex((prev) => (prev + 1) % connections.length)
                }
                aria-label="Next block"
                className="absolute right-4 z-10 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg/90 text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
              >
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </>
        )}

        {/* Toggleable Caption / Description Overlay (`I`) */}
        <AnimatePresence>
          {showInfo && activeBlock && (
            <motion.aside
              key="presentation-caption-overlay"
              variants={glassPopoverVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="arena-spec-surface arena-spec-popover absolute right-6 bottom-5 left-6 z-20 mx-auto max-w-3xl rounded-xl px-5 py-3.5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-medium text-arena-fg">
                    {presentation?.displayTitle || `Untitled ${activeBlock.type}`}
                  </h3>
                  {presentation?.webSnippet && (
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-arena-fg-secondary">
                      {presentation.webSnippet}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3 text-[11px] text-arena-fg-muted">
                  <span>{effectiveType ?? activeBlock.type}</span>
                  {activeBlock.origin === "arena_bridged" && (
                    <ArenaOriginMark href={safeArenaUrl} />
                  )}
                  {safeSourceUrl && (
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-arena-fg hover:underline"
                    >
                      <span>Source</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {/* Subtle Keyboard Hint Footer */}
      <footer className="flex shrink-0 items-center justify-between border-t border-arena-border px-6 py-2.5 text-[11px] text-arena-fg-subtle">
        <span>← / → navigate · I toggle info · Esc exit</span>
        {activeConnection && (
          <span className="arena-mono-axis">
            Connected {formatStableDate(activeConnection.connectedAt, "full")}
          </span>
        )}
      </footer>
    </div>,
    document.body
  );
}
