"use client";

import React, {
  useCallback,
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
import {
  buildPdfDocumentOptions,
  computeSafePdfCanvasDimensions,
  computeVisiblePageWindow,
  safeDestroyPdfDocument,
  type PdfDocumentLike,
  type PdfLoadingTaskLike,
} from "@/lib/pdf-viewer-utils";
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

type PdfPageProxy = {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    canvas: HTMLCanvasElement;
  }) => { promise: Promise<void>; cancel: () => void };
};

type PdfDocumentProxy = PdfDocumentLike & {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
};

const MIN_ZOOM = 0.75;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.25;
const DEFAULT_PAGE_BASE_SIZE = { width: 612, height: 792 };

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

interface PdfPageCanvasProps {
  doc: PdfDocumentProxy;
  pageNumber: number;
  title: string;
  stageWidth: number;
  zoom: number;
  baseWidth: number;
  baseHeight: number;
  onMeasured: (pageNumber: number, width: number, height: number) => void;
  onFirstRender: () => void;
  onFatalError: () => void;
}

const PdfPageCanvas = React.memo(function PdfPageCanvas({
  doc,
  pageNumber,
  title,
  stageWidth,
  zoom,
  baseWidth,
  baseHeight,
  onMeasured,
  onFirstRender,
  onFatalError,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);

  const estimatedDims = useMemo(
    () =>
      computeSafePdfCanvasDimensions({
        baseWidth,
        baseHeight,
        stageWidth,
        zoom,
        dpr: 1,
      }),
    [baseHeight, baseWidth, stageWidth, zoom]
  );

  useEffect(() => {
    let cancelled = false;
    let activeRenderTask: { promise: Promise<void>; cancel: () => void } | null =
      null;
    const canvas = canvasRef.current;

    void (async () => {
      await Promise.resolve();
      if (cancelled || !canvas) return;
      try {
        const pdfPage = await doc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = pdfPage.getViewport({ scale: 1 });
        if (
          Math.abs(baseViewport.width - baseWidth) > 2 ||
          Math.abs(baseViewport.height - baseHeight) > 2
        ) {
          onMeasured(pageNumber, baseViewport.width, baseViewport.height);
        }

        const dpr = Math.min(
          typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
          2
        );
        const dims = computeSafePdfCanvasDimensions({
          baseWidth: baseViewport.width,
          baseHeight: baseViewport.height,
          stageWidth,
          zoom,
          dpr,
        });

        const pixelViewport = pdfPage.getViewport({ scale: dims.renderScale });
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          if (!cancelled) onFatalError();
          return;
        }

        canvas.width = dims.pixelWidth;
        canvas.height = dims.pixelHeight;
        canvas.style.width = `${dims.cssWidth}px`;
        canvas.style.height = `${dims.cssHeight}px`;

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
          setRendered(true);
          onFirstRender();
        }
      } catch (err) {
        if (cancelled) return;
        const errName =
          err && typeof err === "object" && "name" in err
            ? String((err as { name?: unknown }).name)
            : "";
        if (errName === "RenderingCancelledException") return;
        onFatalError();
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
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [
    baseHeight,
    baseWidth,
    doc,
    onFatalError,
    onFirstRender,
    onMeasured,
    pageNumber,
    stageWidth,
    zoom,
  ]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={`${title || "PDF document"} — page ${pageNumber}`}
      style={{
        width: `${estimatedDims.cssWidth}px`,
        height: `${estimatedDims.cssHeight}px`,
      }}
      className={cn(
        "block max-w-none border border-arena-border bg-white shadow-sm transition-opacity duration-[240ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
        rendered ? "opacity-100" : "opacity-0"
      )}
    />
  );
});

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
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [defaultPageSize, setDefaultPageSize] = useState(DEFAULT_PAGE_BASE_SIZE);
  const [pageSizes, setPageSizes] = useState<
    Record<number, { width: number; height: number }>
  >({});
  const [visiblePages, setVisiblePages] = useState<number[]>([1]);
  const [zoom, setZoom] = useState(1);
  const [userViewMode, setUserViewMode] = useState<"inline" | "cover" | null>(
    null
  );
  const [renderEngine, setRenderEngine] = useState<
    "canvas" | "iframe" | "failed"
  >("canvas");
  const [docLoading, setDocLoading] = useState(true);
  const [hasRenderedAnyPage, setHasRenderedAnyPage] = useState(false);
  const [failedCovers, setFailedCovers] = useState<string[]>([]);
  const [prevUrl, setPrevUrl] = useState(url);
  const [stageWidth, setStageWidth] = useState(720);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const programmaticScrollUntilRef = useRef<number>(0);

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
    setPdfDoc(null);
    setDefaultPageSize(DEFAULT_PAGE_BASE_SIZE);
    setPageSizes({});
    setVisiblePages([1]);
    setZoom(1);
    setRenderEngine("canvas");
    setDocLoading(true);
    setHasRenderedAnyPage(false);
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

  const jumpToPage = useCallback(
    (nextPage: number) => {
      const maxPage = numPages ?? 9999;
      const safe = Math.max(1, Math.min(maxPage, Math.floor(nextPage)));
      setPage(safe);
      setDraftPage(String(safe));
      programmaticScrollUntilRef.current = Date.now() + 650;
      const stageEl = stageRef.current;
      const slot = stageEl?.querySelector<HTMLElement>(
        `[data-pdf-page="${safe}"]`
      );
      if (slot && stageEl) {
        const stageTop = stageEl.getBoundingClientRect().top;
        const slotTop = slot.getBoundingClientRect().top;
        const targetScrollTop = stageEl.scrollTop + (slotTop - stageTop) - 16;
        stageEl.scrollTo({
          top: Math.max(0, targetScrollTop),
          behavior: "auto",
        });
      }
    },
    [numPages]
  );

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
  }, [showingCover, healing, renderEngine]);

  // Load PDF document via self-hosted pdfjs-dist worker (with iframe fallback if CORS/binary fails)
  useEffect(() => {
    if (healing || showingCover || renderEngine !== "canvas") return;
    let cancelled = false;
    let loadedDoc: PdfDocumentProxy | null = null;
    let activeLoadingTask: PdfLoadingTaskLike | null = null;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setDocLoading(true);
      setNumPages(null);
      setPdfDoc(null);
      setHasRenderedAnyPage(false);
      try {
        const pdfjs = await import("pdfjs-dist");
        if (cancelled) return;
        if (
          pdfjs.GlobalWorkerOptions &&
          pdfjs.GlobalWorkerOptions.workerSrc !== "/pdf.worker.min.mjs"
        ) {
          pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        }

        const loadingTask = pdfjs.getDocument(buildPdfDocumentOptions(url));
        activeLoadingTask = loadingTask as unknown as PdfLoadingTaskLike;

        const doc = (await loadingTask.promise) as unknown as PdfDocumentProxy;
        if (cancelled) {
          await safeDestroyPdfDocument(activeLoadingTask, doc);
          return;
        }

        // Measure Page 1 immediately so all virtualized page slots share realistic height estimates
        let initialSize = DEFAULT_PAGE_BASE_SIZE;
        try {
          const firstPage = await doc.getPage(1);
          if (!cancelled) {
            const vp = firstPage.getViewport({ scale: 1 });
            if (vp.width > 0 && vp.height > 0) {
              initialSize = { width: vp.width, height: vp.height };
            }
          }
        } catch {
          // Keep default US Letter estimate if page 1 pre-measure fails
        }

        if (cancelled) {
          await safeDestroyPdfDocument(activeLoadingTask, doc);
          return;
        }

        loadedDoc = doc;
        setDefaultPageSize(initialSize);
        setPageSizes({ 1: initialSize });
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setDocLoading(false);
        setVisiblePages([1]);
        setPage((current) => {
          const clamped = Math.max(1, Math.min(doc.numPages, current));
          setDraftPage(String(clamped));
          return clamped;
        });
      } catch {
        if (!cancelled) {
          setPdfDoc(null);
          setDocLoading(false);
          setRenderEngine("iframe");
        }
      }
    })();

    return () => {
      cancelled = true;
      void safeDestroyPdfDocument(activeLoadingTask, loadedDoc);
    };
  }, [url, healing, showingCover, renderEngine]);

  // Shared IntersectionObserver for virtualized continuous scrolling on long documents
  useEffect(() => {
    const stageEl = stageRef.current;
    if (
      !stageEl ||
      !numPages ||
      healing ||
      showingCover ||
      renderEngine !== "canvas" ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const slotMap = new Map<number, HTMLElement>();
    const slotNodes = stageEl.querySelectorAll<HTMLElement>("[data-pdf-page]");
    for (const node of slotNodes) {
      const raw = node.dataset.pdfPage;
      const num = raw ? Number.parseInt(raw, 10) : NaN;
      if (Number.isFinite(num)) {
        slotMap.set(num, node);
      }
    }

    const visibleSet = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const raw = (entry.target as HTMLElement).dataset.pdfPage;
          const pageNum = raw ? Number.parseInt(raw, 10) : NaN;
          if (!Number.isFinite(pageNum)) continue;
          if (entry.isIntersecting) {
            visibleSet.add(pageNum);
          } else {
            visibleSet.delete(pageNum);
          }
        }

        if (visibleSet.size === 0) return;
        const sortedVisible = Array.from(visibleSet).sort((a, b) => a - b);
        setVisiblePages((prev) => {
          if (
            prev.length === sortedVisible.length &&
            prev.every((v, idx) => v === sortedVisible[idx])
          ) {
            return prev;
          }
          return sortedVisible;
        });

        if (Date.now() >= programmaticScrollUntilRef.current) {
          const stageRect = stageEl.getBoundingClientRect();
          const anchorY = stageRect.top + stageRect.height * 0.25;
          let bestPage = sortedVisible[0];
          let bestDist = Number.POSITIVE_INFINITY;
          for (const p of sortedVisible) {
            const slot = slotMap.get(p);
            if (!slot) continue;
            const rect = slot.getBoundingClientRect();
            const dist = Math.abs(rect.top - anchorY);
            if (dist < bestDist) {
              bestDist = dist;
              bestPage = p;
            }
          }
          setPage((prev) => {
            if (prev === bestPage) return prev;
            setDraftPage(String(bestPage));
            return bestPage;
          });
        }
      },
      {
        root: stageEl,
        rootMargin: "900px 0px",
        threshold: 0.01,
      }
    );

    for (const el of slotMap.values()) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
    };
  }, [numPages, healing, showingCover, renderEngine]);

  const activeWindow = useMemo(
    () => computeVisiblePageWindow(visiblePages, page, numPages ?? 0, 2, 10),
    [numPages, page, visiblePages]
  );

  const handlePageMeasured = useCallback(
    (pageNumber: number, width: number, height: number) => {
      setPageSizes((prev) => {
        const existing = prev[pageNumber];
        if (
          existing &&
          Math.abs(existing.width - width) <= 2 &&
          Math.abs(existing.height - height) <= 2
        ) {
          return prev;
        }
        return { ...prev, [pageNumber]: { width, height } };
      });
    },
    []
  );

  const handleFirstPageRender = useCallback(() => {
    setHasRenderedAnyPage(true);
  }, []);

  const handleFatalCanvasError = useCallback(() => {
    setDocLoading(false);
    setRenderEngine("iframe");
  }, []);

  const pageNumbers = useMemo(
    () =>
      numPages ? Array.from({ length: numPages }, (_, idx) => idx + 1) : [],
    [numPages]
  );

  const iframeSrc = `${url}#page=${page}`;
  const showInitialOverlay = docLoading || (Boolean(pdfDoc) && !hasRenderedAnyPage);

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

      {/* Body: Cover Preview, Virtualized Multi-Page PDF.js Canvas Stack, or Iframe Fallback */}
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
        <div className="relative h-[54dvh] min-h-[320px] w-full bg-arena-surface/40 min-[521px]:h-[calc(100dvh-14rem)] min-[521px]:min-h-[400px] min-[521px]:max-h-[820px]">
          <div
            aria-hidden={!showInitialOverlay}
            className={cn(
              "pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-arena-bg/70 text-xs text-arena-fg-muted transition-opacity duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
              showInitialOverlay ? "opacity-100" : "opacity-0"
            )}
          >
            Loading document…
          </div>
          <div ref={stageRef} className="h-full w-full overflow-auto p-4">
            <div className="mx-auto w-fit space-y-4">
              {pdfDoc &&
                pageNumbers.map((pageNumber) => {
                  const baseSize = pageSizes[pageNumber] ?? defaultPageSize;
                  const slotDims = computeSafePdfCanvasDimensions({
                    baseWidth: baseSize.width,
                    baseHeight: baseSize.height,
                    stageWidth,
                    zoom,
                    dpr: 1,
                  });
                  const shouldRenderCanvas = activeWindow.has(pageNumber);

                  return (
                    <div
                      key={pageNumber}
                      data-pdf-page={pageNumber}
                      style={{
                        width: `${slotDims.cssWidth}px`,
                        height: `${slotDims.cssHeight}px`,
                      }}
                      className="relative flex items-center justify-center bg-arena-surface/60"
                    >
                      {shouldRenderCanvas ? (
                        <PdfPageCanvas
                          doc={pdfDoc}
                          pageNumber={pageNumber}
                          title={title}
                          stageWidth={stageWidth}
                          zoom={zoom}
                          baseWidth={baseSize.width}
                          baseHeight={baseSize.height}
                          onMeasured={handlePageMeasured}
                          onFirstRender={handleFirstPageRender}
                          onFatalError={handleFatalCanvasError}
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center border border-arena-border bg-arena-bg/80 text-xs text-arena-fg-subtle">
                          <span className="arena-mono-axis">
                            Page {pageNumber}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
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
