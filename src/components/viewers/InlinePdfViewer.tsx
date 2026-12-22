"use client";

import React, { useMemo, useState, useSyncExternalStore } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface InlinePdfViewerProps {
  url: string;
  title: string;
  fileSizeBytes?: number | null;
  coverImageUrl?: string | null;
  coverFallbackUrls?: string[];
  arenaUrl?: string | null;
  healing?: boolean;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function subscribeCompactViewport(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }
  const mql = window.matchMedia("(max-width: 520px)");
  mql.addEventListener("change", callback);
  return () => mql.removeEventListener("change", callback);
}

function getCompactViewportSnapshot(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return window.innerWidth <= 520;
}

export function InlinePdfViewer({
  url,
  title,
  fileSizeBytes,
  coverImageUrl,
  coverFallbackUrls,
  arenaUrl,
  healing = false,
}: InlinePdfViewerProps) {
  const [page, setPage] = useState(1);
  const [draftPage, setDraftPage] = useState("1");
  const [userViewMode, setUserViewMode] = useState<"inline" | "cover" | null>(
    null
  );
  const [iframeFailed, setIframeFailed] = useState(false);
  const [failedCovers, setFailedCovers] = useState<string[]>([]);
  const [prevUrl, setPrevUrl] = useState(url);

  const isCompactViewport = useSyncExternalStore(
    subscribeCompactViewport,
    getCompactViewportSnapshot,
    () => false
  );

  if (prevUrl !== url) {
    setPrevUrl(url);
    setPage(1);
    setDraftPage("1");
    setIframeFailed(false);
    setUserViewMode(null);
  }

  const coverCandidates = useMemo(() => {
    const list: string[] = [];
    const seen = new Set<string>();
    const push = (candidate: string | null | undefined) => {
      if (!candidate) return;
      const trimmed = candidate.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      list.push(trimmed);
    };
    push(coverImageUrl);
    if (coverFallbackUrls) {
      for (const u of coverFallbackUrls) push(u);
    }
    return list;
  }, [coverFallbackUrls, coverImageUrl]);

  const activeCover =
    coverCandidates.find((c) => !failedCovers.includes(c)) ?? null;

  const jumpToPage = (nextPage: number) => {
    const safe = Math.max(1, Math.min(9999, Math.floor(nextPage)));
    setPage(safe);
    setDraftPage(String(safe));
  };

  const viewMode: "inline" | "cover" =
    userViewMode ?? (isCompactViewport && activeCover ? "cover" : "inline");

  const iframeSrc = `${url}#page=${page}`;
  const showingCover =
    Boolean(activeCover) && (viewMode === "cover" || iframeFailed);

  return (
    <div className="flex w-full max-w-4xl flex-col border border-arena-border bg-arena-bg">
      {/* Clean Matte PDF Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-3.5 py-2 text-xs text-arena-fg-muted">
        <div className="flex items-center gap-2">
          <span className="arena-mono-axis border border-arena-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-arena-fg">
            PDF
          </span>
          {fileSizeBytes ? (
            <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
              {formatBytes(fileSizeBytes)}
            </span>
          ) : null}
          {activeCover && (
            <div
              role="group"
              aria-label="PDF view mode"
              className="ml-1 inline-flex items-center border border-arena-border bg-arena-bg"
            >
              <button
                type="button"
                onClick={() => {
                  setIframeFailed(false);
                  setUserViewMode("inline");
                }}
                aria-pressed={!showingCover}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[11px] transition-colors",
                  !showingCover
                    ? "bg-arena-surface font-medium text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                <FileText className="h-3 w-3" aria-hidden="true" />
                <span>Document</span>
              </button>
              <button
                type="button"
                onClick={() => setUserViewMode("cover")}
                aria-pressed={showingCover}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 border-l border-arena-border px-2 py-0.5 text-[11px] transition-colors",
                  showingCover
                    ? "bg-arena-surface font-medium text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                <ImageIcon className="h-3 w-3" aria-hidden="true" />
                <span>Cover</span>
              </button>
            </div>
          )}
        </div>

        {!showingCover && !healing && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number.parseInt(draftPage, 10);
              if (Number.isFinite(parsed) && parsed >= 1) {
                jumpToPage(parsed);
              }
            }}
            className="flex items-center gap-1.5"
          >
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => jumpToPage(page - 1)}
              aria-label="Previous PDF page"
              className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-default disabled:opacity-35"
            >
              <ChevronLeft className="h-3 w-3" aria-hidden="true" />
            </button>
            <label className="flex items-center gap-1 text-[11px]">
              <span>Page</span>
              <input
                type="number"
                min={1}
                max={9999}
                value={draftPage}
                onChange={(e) => setDraftPage(e.target.value)}
                aria-label="Jump to PDF page"
                className="arena-mono-axis w-12 border border-arena-border bg-transparent px-1.5 py-0.5 text-center text-[11px] text-arena-fg focus:border-arena-fg focus:outline-none"
              />
            </label>
            <button
              type="button"
              onClick={() => jumpToPage(page + 1)}
              aria-label="Next PDF page"
              className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </form>
        )}

        <div className="flex items-center gap-3 text-[11px]">
          <a
            href={iframeSrc}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <span>Open</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href={url}
            download={title || "document.pdf"}
            className="inline-flex items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>Download</span>
          </a>
        </div>
      </div>

      {/* Body: Cover Preview Fallback or Inline PDF Frame */}
      {healing ? (
        <div className="flex min-h-[380px] flex-col items-center justify-center gap-4 px-6 py-10 text-center">
          {activeCover && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={activeCover}
              alt={title || "PDF cover preview"}
              referrerPolicy="no-referrer"
              onError={() =>
                setFailedCovers((prev) =>
                  prev.includes(activeCover) ? prev : [...prev, activeCover]
                )
              }
              className="max-h-[46dvh] w-auto max-w-full object-contain"
            />
          )}
          <p className="text-xs text-arena-fg-muted">
            Caching PDF locally for inline reading…
          </p>
        </div>
      ) : showingCover && activeCover ? (
        <div className="flex flex-col items-center justify-center gap-4 px-6 py-8 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={activeCover}
            alt={title || "PDF cover preview"}
            referrerPolicy="no-referrer"
            onError={() =>
              setFailedCovers((prev) =>
                prev.includes(activeCover) ? prev : [...prev, activeCover]
              )
            }
            className="max-h-[58dvh] w-auto max-w-full object-contain"
          />
          <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-arena-fg-muted">
            <a
              href={iframeSrc}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-arena-fg hover:underline"
            >
              <span>Open PDF in new tab</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
            {arenaUrl && (
              <a
                href={arenaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-arena-fg hover:underline"
              >
                <span>Open on Are.na</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
      ) : (
        <iframe
          key={`${url}:${page}`}
          src={iframeSrc}
          title={title || "PDF document"}
          onError={() => {
            if (activeCover) setIframeFailed(true);
          }}
          className="h-[52dvh] min-h-[300px] w-full border-0 bg-arena-bg min-[521px]:h-[calc(100dvh-14rem)] min-[521px]:min-h-[380px] min-[521px]:max-h-[820px]"
        />
      )}
    </div>
  );
}

