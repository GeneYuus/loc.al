"use client";

import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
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

type PdfDocumentProxy = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
  destroy: () => Promise<void> | void;
};

type PdfPageProxy = {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    canvas: HTMLCanvasElement;
  }) => { promise: Promise<void>; cancel: () => void };
};

const MIN_ZOOM = 0.75;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.25;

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
  const [numPages, setNumPages] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [userViewMode, setUserViewMode] = useState<"inline" | "cover" | null>(
    null
  );
  const [renderEngine, setRenderEngine] = useState<
    "canvas" | "iframe" | "failed"
  >("canvas");
  const [canvasLoading, setCanvasLoading] = useState(true);
  const [hasRenderedPage, setHasRenderedPage] = useState(false);
  const [failedCovers, setFailedCovers] = useState<string[]>([]);
  const [prevUrl, setPrevUrl] = useState(url);
  const [stageWidth, setStageWidth] = useState(720);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<PdfDocumentProxy | null>(null);

  const isCompactViewport = useSyncExternalStore(
    subscribeCompactViewport,
    getCompactViewportSnapshot,
    () => false
  );

  if (prevUrl !== url) {
    setPrevUrl(url);
    setPage(1);
    setDraftPage("1");
    setNumPages(null);
    setZoom(1);
    setRenderEngine("canvas");
    setCanvasLoading(true);
    setHasRenderedPage(false);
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

  const viewMode: "inline" | "cover" =
    userViewMode ?? (isCompactViewport && activeCover ? "cover" : "inline");

  const showingCover =
    Boolean(activeCover) &&
    (viewMode === "cover" || renderEngine === "failed");

  const jumpToPage = (nextPage: number) => {
    const maxPage = numPages ?? 9999;
    const safe = Math.max(1, Math.min(maxPage, Math.floor(nextPage)));
    setPage(safe);
    setDraftPage(String(safe));
  };

  // Observe available stage width for crisp fit-to-width canvas scaling
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (width && width > 120) {
        setStageWidth(Math.floor(width));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [showingCover, healing]);

  // Load PDF document via self-hosted pdfjs-dist worker (with iframe fallback if CORS/binary fails)
  useEffect(() => {
    if (healing || showingCover || renderEngine !== "canvas") return;
    let cancelled = false;
    let loadedDoc: PdfDocumentProxy | null = null;
    let destroyLoadingTask: (() => Promise<void> | void) | null = null;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setCanvasLoading(true);
      setNumPages(null);
      try {
        const pdfjs = await import("pdfjs-dist");
        if (cancelled) return;
        if (
          pdfjs.GlobalWorkerOptions &&
          pdfjs.GlobalWorkerOptions.workerSrc !== "/pdf.worker.min.mjs"
        ) {
          pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        }

        const loadingTask = pdfjs.getDocument({
          url,
          withCredentials: url.startsWith("/"),
        });
        destroyLoadingTask = () => loadingTask.destroy();

        const doc = (await loadingTask.promise) as unknown as PdfDocumentProxy;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        loadedDoc = doc;
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
        setPage((current) => {
          const clamped = Math.max(1, Math.min(doc.numPages, current));
          setDraftPage(String(clamped));
          return clamped;
        });
      } catch {
        if (!cancelled) {
          pdfDocRef.current = null;
          setCanvasLoading(false);
          setRenderEngine("iframe");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (pdfDocRef.current === loadedDoc) {
        pdfDocRef.current = null;
      }
      if (loadedDoc) {
        void Promise.resolve(loadedDoc.destroy()).catch(() => undefined);
      } else if (destroyLoadingTask) {
        void Promise.resolve(destroyLoadingTask()).catch(() => undefined);
      }
    };
  }, [url, healing, showingCover, renderEngine]);

  // Render active page to HiDPI canvas
  useEffect(() => {
    if (
      healing ||
      showingCover ||
      renderEngine !== "canvas" ||
      !numPages ||
      !pdfDocRef.current
    ) {
      return;
    }

    let cancelled = false;
    let activeRenderTask: { promise: Promise<void>; cancel: () => void } | null =
      null;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      const doc = pdfDocRef.current;
      const canvas = canvasRef.current;
      if (!doc || !canvas) return;
      setCanvasLoading(true);
      try {
        const safePage = Math.max(1, Math.min(doc.numPages, page));
        const pdfPage = await doc.getPage(safePage);
        if (cancelled) return;

        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const innerWidth = Math.max(240, stageWidth - 32);
        const fitScale = innerWidth / Math.max(1, baseViewport.width);
        const cssScale = Math.max(0.4, Math.min(3.5, fitScale * zoom));
        const dpr = Math.min(
          typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
          2
        );

        const cssViewport = pdfPage.getViewport({ scale: cssScale });
        const pixelViewport = pdfPage.getViewport({ scale: cssScale * dpr });

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          if (!cancelled) setRenderEngine("iframe");
          return;
        }

        canvas.width = Math.max(1, Math.floor(pixelViewport.width));
        canvas.height = Math.max(1, Math.floor(pixelViewport.height));
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = pdfPage.render({
          canvasContext: ctx,
          viewport: pixelViewport,
          canvas,
        });
        activeRenderTask = renderTask;
        await renderTask.promise;
        if (!cancelled) {
          setHasRenderedPage(true);
          setCanvasLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        const errName =
          err && typeof err === "object" && "name" in err
            ? String((err as { name?: unknown }).name)
            : "";
        if (errName === "RenderingCancelledException") return;
        setCanvasLoading(false);
        setRenderEngine("iframe");
      }
    })();

    return () => {
      cancelled = true;
      if (activeRenderTask) {
        try {
          activeRenderTask.cancel();
        } catch {
          // Ignore cancellation races
        }
      }
    };
  }, [page, numPages, zoom, stageWidth, healing, showingCover, renderEngine]);

  const iframeSrc = `${url}#page=${page}`;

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
                  setRenderEngine("canvas");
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
          <div className="flex flex-wrap items-center gap-3">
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
                  max={numPages ?? 9999}
                  value={draftPage}
                  onChange={(e) => setDraftPage(e.target.value)}
                  aria-label="Jump to PDF page"
                  className="arena-mono-axis w-11 border border-arena-border bg-transparent px-1 py-0.5 text-center text-[11px] text-arena-fg focus:border-arena-fg focus:outline-none"
                />
                {numPages ? (
                  <span className="arena-mono-axis text-arena-fg-subtle">
                    / {numPages}
                  </span>
                ) : null}
              </label>
              <button
                type="button"
                disabled={numPages !== null && page >= numPages}
                onClick={() => jumpToPage(page + 1)}
                aria-label="Next PDF page"
                className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-default disabled:opacity-35"
              >
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </form>

            {renderEngine === "canvas" && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={zoom <= MIN_ZOOM}
                  onClick={() =>
                    setZoom((z) =>
                      Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2)))
                    )
                  }
                  aria-label="Zoom out PDF"
                  className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-default disabled:opacity-35"
                >
                  <ZoomOut className="h-3 w-3" aria-hidden="true" />
                </button>
                <span className="arena-mono-axis min-w-[36px] text-center text-[11px] text-arena-fg-muted">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  disabled={zoom >= MAX_ZOOM}
                  onClick={() =>
                    setZoom((z) =>
                      Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2)))
                    )
                  }
                  aria-label="Zoom in PDF"
                  className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-default disabled:opacity-35"
                >
                  <ZoomIn className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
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

      {/* Body: Cover Preview, Native PDF.js HiDPI Canvas, or Iframe Fallback */}
      {healing ? (
        <div className="flex min-h-[380px] flex-col items-center justify-center gap-4 px-6 py-10 text-center">
          {activeCover && (
            <ProgressiveBlockImage
              src={activeCover}
              alt={title || "PDF cover preview"}
              priority
              containerClassName="h-auto w-full"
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
          <ProgressiveBlockImage
            src={activeCover}
            alt={title || "PDF cover preview"}
            priority
            containerClassName="h-auto w-full"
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
      ) : renderEngine === "canvas" ? (
        <div
          ref={stageRef}
          className="relative flex h-[54dvh] min-h-[320px] w-full flex-col items-center overflow-auto bg-arena-surface/40 p-4 min-[521px]:h-[calc(100dvh-14rem)] min-[521px]:min-h-[400px] min-[521px]:max-h-[820px]"
        >
          <div
            aria-hidden={!canvasLoading}
            className={cn(
              "pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-arena-bg/70 text-xs text-arena-fg-muted transition-opacity duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
              canvasLoading ? "opacity-100" : "opacity-0"
            )}
          >
            Rendering page {page}…
          </div>
          <canvas
            ref={canvasRef}
            aria-label={`${title || "PDF document"} — page ${page}`}
            className={cn(
              "block max-w-none border border-arena-border bg-white shadow-sm transition-opacity duration-[240ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
              canvasLoading
                ? hasRenderedPage
                  ? "opacity-45"
                  : "opacity-0"
                : "opacity-100"
            )}
          />
        </div>
      ) : (
        <iframe
          key={`${url}:${page}`}
          src={iframeSrc}
          title={title || "PDF document"}
          onError={() => {
            if (activeCover) setRenderEngine("failed");
          }}
          className="h-[52dvh] min-h-[300px] w-full border-0 bg-arena-bg min-[521px]:h-[calc(100dvh-14rem)] min-[521px]:min-h-[380px] min-[521px]:max-h-[820px]"
        />
      )}
    </div>
  );
}
