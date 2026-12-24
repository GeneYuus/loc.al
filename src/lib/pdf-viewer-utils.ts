export const MAX_PDF_CANVAS_EDGE = 8192;
export const MAX_PDF_CANVAS_AREA = 12_000_000;
export const PDF_RANGE_CHUNK_SIZE = 262_144;

export interface PdfLoadingTaskLike {
  destroy?: () => Promise<void> | void;
  destroyed?: boolean;
}

export interface PdfDocumentLike {
  numPages: number;
  cleanup?: (keepLoadedFonts?: boolean) => Promise<void> | void;
  destroy?: () => Promise<void> | void;
  loadingTask?: PdfLoadingTaskLike | null;
}

export interface PdfDocumentOptions {
  url: string;
  withCredentials: boolean;
  disableAutoFetch?: boolean;
  disableStream?: boolean;
  rangeChunkSize?: number;
}

export interface PdfCanvasDimensionsInput {
  baseWidth: number;
  baseHeight: number;
  stageWidth: number;
  zoom: number;
  dpr: number;
}

export interface PdfCanvasDimensions {
  cssScale: number;
  renderScale: number;
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

/**
 * Safely tears down a pdfjs-dist v5/v6 document & loading task without throwing
 * when `PDFDocumentProxy.destroy()` is absent (removed in pdfjs-dist v6).
 */
export async function safeDestroyPdfDocument(
  loadingTask: PdfLoadingTaskLike | null | undefined,
  doc: PdfDocumentLike | null | undefined
): Promise<void> {
  if (doc && typeof doc.cleanup === "function") {
    try {
      await Promise.resolve(doc.cleanup());
    } catch {
      // Ignore cleanup races on partially loaded or aborted documents
    }
  }

  const candidateTask = loadingTask ?? doc?.loadingTask ?? null;
  if (
    candidateTask &&
    typeof candidateTask.destroy === "function" &&
    !candidateTask.destroyed
  ) {
    try {
      await Promise.resolve(candidateTask.destroy());
      return;
    } catch {
      // Fall through safely
    }
  }

  if (doc && typeof doc.destroy === "function") {
    try {
      await Promise.resolve(doc.destroy());
    } catch {
      // Ignore teardown races
    }
  }
}

/**
 * Computes CSS layout size and hardware-clamped backing pixel dimensions
 * so high-DPI / tall / zoomed PDF pages never exceed browser canvas GPU limits.
 */
export function computeSafePdfCanvasDimensions(
  input: PdfCanvasDimensionsInput
): PdfCanvasDimensions {
  const safeBaseWidth = Math.max(1, Number.isFinite(input.baseWidth) ? input.baseWidth : 612);
  const safeBaseHeight = Math.max(1, Number.isFinite(input.baseHeight) ? input.baseHeight : 792);
  const safeStageWidth = Math.max(240, Number.isFinite(input.stageWidth) ? input.stageWidth : 720);
  const safeZoom = Math.max(0.25, Math.min(4, Number.isFinite(input.zoom) ? input.zoom : 1));
  const safeDpr = Math.max(1, Math.min(2, Number.isFinite(input.dpr) ? input.dpr : 1));

  const innerWidth = Math.max(240, safeStageWidth - 32);
  const fitScale = innerWidth / safeBaseWidth;
  const cssScale = Math.max(0.4, Math.min(3.5, fitScale * safeZoom));

  const cssWidth = Math.max(1, Math.floor(safeBaseWidth * cssScale));
  const cssHeight = Math.max(1, Math.floor(safeBaseHeight * cssScale));

  let renderScale = cssScale * safeDpr;
  const maxEdgeScale = Math.min(
    MAX_PDF_CANVAS_EDGE / safeBaseWidth,
    MAX_PDF_CANVAS_EDGE / safeBaseHeight
  );
  if (renderScale > maxEdgeScale) {
    renderScale = maxEdgeScale;
  }

  const projectedArea =
    safeBaseWidth * renderScale * (safeBaseHeight * renderScale);
  if (projectedArea > MAX_PDF_CANVAS_AREA) {
    const areaScaleFactor = Math.sqrt(MAX_PDF_CANVAS_AREA / projectedArea);
    renderScale *= areaScaleFactor;
  }

  renderScale = Math.max(0.1, renderScale);

  const pixelWidth = Math.max(
    1,
    Math.min(MAX_PDF_CANVAS_EDGE, Math.floor(safeBaseWidth * renderScale))
  );
  const pixelHeight = Math.max(
    1,
    Math.min(MAX_PDF_CANVAS_EDGE, Math.floor(safeBaseHeight * renderScale))
  );

  return {
    cssScale,
    renderScale,
    cssWidth,
    cssHeight,
    pixelWidth,
    pixelHeight,
  };
}

/**
 * Builds pdfjs-dist `getDocument()` parameters with HTTP byte-range streaming
 * enabled for same-origin `/api/media/` PDFs so long documents open immediately.
 */
export function buildPdfDocumentOptions(url: string): PdfDocumentOptions {
  const isSameOrigin = url.startsWith("/");
  const isLocalMediaRoute = url.startsWith("/api/media/");

  if (isLocalMediaRoute) {
    return {
      url,
      withCredentials: true,
      disableAutoFetch: true,
      disableStream: false,
      rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
    };
  }

  return {
    url,
    withCredentials: isSameOrigin,
  };
}

/**
 * Computes the bounded set of 1-indexed PDF pages that should stay mounted
 * as live canvas instances around the visible viewport window.
 */
export function computeVisiblePageWindow(
  visiblePages: Iterable<number>,
  currentPage: number,
  numPages: number,
  buffer = 2,
  maxActivePages = 10
): Set<number> {
  const total = Math.max(0, Math.floor(numPages));
  if (total === 0) return new Set();

  const safeCurrent = Math.max(1, Math.min(total, Math.floor(currentPage) || 1));
  const safeBuffer = Math.max(0, Math.floor(buffer));
  const safeMax = Math.max(1, Math.floor(maxActivePages));

  const anchors: number[] = [];
  for (const p of visiblePages) {
    const n = Math.floor(p);
    if (n >= 1 && n <= total) {
      anchors.push(n);
    }
  }
  if (anchors.length === 0) {
    anchors.push(safeCurrent);
  }

  const candidates = new Set<number>();
  for (const anchor of anchors) {
    const start = Math.max(1, anchor - safeBuffer);
    const end = Math.min(total, anchor + safeBuffer);
    for (let p = start; p <= end; p++) {
      candidates.add(p);
    }
  }
  candidates.add(safeCurrent);

  if (candidates.size <= safeMax) {
    return candidates;
  }

  const sorted = Array.from(candidates).sort((a, b) => {
    const distA = Math.abs(a - safeCurrent);
    const distB = Math.abs(b - safeCurrent);
    if (distA !== distB) return distA - distB;
    return a - b;
  });

  return new Set(sorted.slice(0, safeMax));
}
