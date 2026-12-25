"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import {
  decodeImageElement,
  hasDecodedImage,
  isSvgImageUrl,
  markDecodedImage,
} from "@/lib/image-decode-cache";
import { cn } from "@/lib/utils";

export interface ZoomPanImageStageProps {
  src: string;
  /** Already-cached grid preview URL shown instantly on Frame 0 while HD loads */
  previewSrc?: string | null;
  /** Tiny inline blurDataUrl or low-res fallback shown if previewSrc is absent */
  blurSrc?: string | null;
  fallbackSrc?: string | null;
  fallbackSrcs?: string[];
  downloadUrl?: string | null;
  arenaUrl?: string | null;
  alt: string;
  title?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  knownWidth?: number | null;
  knownHeight?: number | null;
  megapixels?: number | null;
  isAnimated?: boolean;
  chipLabel?: string | null;
  onZoomStateChange?: (zoomed: boolean) => void;
  onRequestHeal?: () => Promise<string[] | string | null>;
}

const MIN_ZOOM_RATIO = 1;
const MAX_PIXEL_SCALE = 8;
const MAX_SVG_ZOOM_RATIO = 4;
const FIT_SNAP_EPSILON = 0.015;

function isNonBrowserNativeImageFormat(
  mimeType: string | null | undefined,
  url: string
): boolean {
  const mime = (mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    mime === "image/vnd.adobe.photoshop" ||
    mime === "image/tiff" ||
    mime === "image/heic" ||
    mime === "image/heif" ||
    mime === "image/jxl"
  ) {
    return true;
  }
  return /\.(?:psd|tiff?|heic|heif|jxl|dng|cr2|nef|arw|raw|eps|ai)(?:\?|$|#)/i.test(
    url
  );
}

function getTouchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

function getTouchMidpoint(t1: Touch, t2: Touch): { x: number; y: number } {
  return {
    x: (t1.clientX + t2.clientX) / 2,
    y: (t1.clientY + t2.clientY) / 2,
  };
}

function formatFileSize(bytes: number | null | undefined): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function ZoomPanImageStage({
  src,
  previewSrc,
  blurSrc,
  fallbackSrc,
  fallbackSrcs,
  downloadUrl,
  arenaUrl,
  alt,
  title,
  mimeType,
  fileSizeBytes,
  knownWidth,
  knownHeight,
  megapixels,
  isAnimated = false,
  chipLabel,
  onZoomStateChange,
  onRequestHeal,
}: ZoomPanImageStageProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const [failedSrcs, setFailedSrcs] = useState<string[]>([]);
  const [healedUrls, setHealedUrls] = useState<string[]>([]);
  const [healing, setHealing] = useState(false);
  const healAttemptedRef = useRef(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(
    knownWidth && knownHeight ? { w: knownWidth, h: knownHeight } : null
  );
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: 800,
    h: 600,
  });

  // Reset state cleanly whenever the primary image source changes
  const [prevSrc, setPrevSrc] = useState(src);
  const [zoomRatio, setZoomRatio] = useState(MIN_ZOOM_RATIO);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [pinching, setPinching] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);

  if (prevSrc !== src) {
    setPrevSrc(src);
    setFailedSrcs([]);
    setHealedUrls([]);
    setHealing(false);
    setPreviewFailed(false);
    setNaturalSize(
      knownWidth && knownHeight ? { w: knownWidth, h: knownHeight } : null
    );
    setZoomRatio(MIN_ZOOM_RATIO);
    setPan({ x: 0, y: 0 });
    setDragging(false);
    setPinching(false);
  }

  useEffect(() => {
    healAttemptedRef.current = false;
  }, [src]);

  // Synchronous mirrors for smooth high-frequency wheel/touch gesture math
  const zoomRatioRef = useRef(zoomRatio);
  const panRef = useRef(pan);
  useEffect(() => {
    zoomRatioRef.current = zoomRatio;
  }, [zoomRatio]);
  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  const mouseDragRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const touchGestureRef = useRef<
    | {
        mode: "pinch";
        startDist: number;
        startRatio: number;
        lastMidX: number;
        lastMidY: number;
      }
    | {
        mode: "pan";
        startX: number;
        startY: number;
        originX: number;
        originY: number;
      }
    | null
  >(null);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize((prev) =>
          Math.abs(prev.w - rect.width) < 0.5 &&
          Math.abs(prev.h - rect.height) < 0.5
            ? prev
            : { w: rect.width, h: rect.height }
        );
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const candidates = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const push = (candidate: string | null | undefined) => {
      if (!candidate || typeof candidate !== "string") return;
      const trimmed = candidate.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      ordered.push(trimmed);
    };
    push(src);
    push(fallbackSrc);
    for (const url of healedUrls) push(url);
    if (fallbackSrcs) {
      for (const url of fallbackSrcs) push(url);
    }
    return ordered;
  }, [fallbackSrc, fallbackSrcs, healedUrls, src]);

  const activeSrc =
    candidates.find((candidate) => !failedSrcs.includes(candidate)) ?? null;

  const activeSrcLooksRaster = Boolean(
    activeSrc &&
      /\.(?:webp|jpe?g|png|gif|avif|bmp|ico)(?:$|\?|#)/i.test(activeSrc)
  );
  const isSvgAsset =
    isSvgImageUrl(activeSrc) ||
    (!activeSrcLooksRaster &&
      (mimeType ?? "").split(";")[0]?.trim().toLowerCase() === "image/svg+xml");

  // Track decode-gated HD reveal per active candidate URL
  const [revealState, setRevealState] = useState<{
    url: string | null;
    status: "instant" | "loading" | "revealed";
    previewMounted: boolean;
  }>(() => {
    const cached = hasDecodedImage(activeSrc);
    return {
      url: activeSrc,
      status: cached ? "instant" : "loading",
      previewMounted: !cached,
    };
  });

  if (revealState.url !== activeSrc) {
    const cached = hasDecodedImage(activeSrc);
    setRevealState({
      url: activeSrc,
      status: cached ? "instant" : "loading",
      previewMounted: !cached,
    });
  }

  const activeSrcRef = useRef<string | null>(activeSrc);
  useEffect(() => {
    activeSrcRef.current = activeSrc;
  }, [activeSrc]);

  useLayoutEffect(() => {
    if (!activeSrc) return;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      markDecodedImage(activeSrc);
      setRevealState((prev) =>
        prev.url === activeSrc && prev.status === "instant" && !prev.previewMounted
          ? prev
          : { url: activeSrc, status: "instant", previewMounted: false }
      );
    }
  }, [activeSrc]);

  useEffect(() => {
    if (revealState.status !== "revealed" || !revealState.previewMounted) return;
    const timer = window.setTimeout(() => {
      setRevealState((prev) =>
        prev.url === activeSrc ? { ...prev, previewMounted: false } : prev
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [activeSrc, revealState.previewMounted, revealState.status]);

  const triggerHeal = useCallback(async () => {
    if (!onRequestHeal || healAttemptedRef.current) return;
    healAttemptedRef.current = true;
    setHealing(true);
    try {
      const result = await onRequestHeal();
      const nextUrls = Array.isArray(result)
        ? result.filter(Boolean)
        : typeof result === "string" && result.trim()
          ? [result.trim()]
          : [];
      if (nextUrls.length > 0) {
        setHealedUrls((prev) => Array.from(new Set([...nextUrls, ...prev])));
        setFailedSrcs((prev) => prev.filter((u) => !nextUrls.includes(u)));
      }
    } catch {
      // Best-effort heal
    } finally {
      setHealing(false);
    }
  }, [onRequestHeal]);

  // Auto-trigger one-shot heal from Are.na CDN when all current candidates fail
  useEffect(() => {
    if (!activeSrc && onRequestHeal && !healAttemptedRef.current && !healing) {
      void triggerHeal();
    }
  }, [activeSrc, healing, onRequestHeal, triggerHeal]);

  const handleManualRetry = useCallback(() => {
    healAttemptedRef.current = false;
    setFailedSrcs([]);
    if (onRequestHeal) {
      void triggerHeal();
    }
  }, [onRequestHeal, triggerHeal]);

  const effectiveWidth = naturalSize?.w ?? knownWidth ?? null;
  const effectiveHeight = naturalSize?.h ?? knownHeight ?? null;

  const fitScale =
    effectiveWidth && effectiveHeight && viewportSize.w > 0 && viewportSize.h > 0
      ? Math.min(
          1,
          viewportSize.w / effectiveWidth,
          viewportSize.h / effectiveHeight
        )
      : 1;

  const maxZoomRatio = isSvgAsset
    ? MAX_SVG_ZOOM_RATIO
    : Math.max(
        MAX_PIXEL_SCALE,
        fitScale > 0 ? MAX_PIXEL_SCALE / fitScale : MAX_PIXEL_SCALE
      );

  const isZoomed = zoomRatio > MIN_ZOOM_RATIO + FIT_SNAP_EPSILON;
  const displayPercent = Math.max(1, Math.round(fitScale * zoomRatio * 100));

  useEffect(() => {
    onZoomStateChange?.(isZoomed || pinching);
  }, [isZoomed, onZoomStateChange, pinching]);

  const clampPanForRatio = useCallback(
    (nextX: number, nextY: number, ratio: number): { x: number; y: number } => {
      if (ratio <= MIN_ZOOM_RATIO + FIT_SNAP_EPSILON) {
        return { x: 0, y: 0 };
      }
      const el = viewportRef.current;
      const img = imgRef.current;
      const vw = el?.clientWidth || viewportSize.w;
      const vh = el?.clientHeight || viewportSize.h;
      const baseW =
        img?.offsetWidth ||
        (effectiveWidth ? effectiveWidth * fitScale : vw);
      const baseH =
        img?.offsetHeight ||
        (effectiveHeight ? effectiveHeight * fitScale : vh);

      const scaledW = baseW * ratio;
      const scaledH = baseH * ratio;
      const maxX = Math.max(0, (scaledW - vw) / 2);
      const maxY = Math.max(0, (scaledH - vh) / 2);

      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [effectiveHeight, effectiveWidth, fitScale, viewportSize.h, viewportSize.w]
  );

  const commitZoomState = useCallback(
    (nextRatioRaw: number, nextPanRaw: { x: number; y: number }) => {
      const clampedRatio = Math.min(
        maxZoomRatio,
        Math.max(MIN_ZOOM_RATIO, nextRatioRaw)
      );
      if (clampedRatio <= MIN_ZOOM_RATIO + FIT_SNAP_EPSILON) {
        zoomRatioRef.current = MIN_ZOOM_RATIO;
        panRef.current = { x: 0, y: 0 };
        setZoomRatio(MIN_ZOOM_RATIO);
        setPan({ x: 0, y: 0 });
        return;
      }
      const clampedPan = clampPanForRatio(
        nextPanRaw.x,
        nextPanRaw.y,
        clampedRatio
      );
      zoomRatioRef.current = clampedRatio;
      panRef.current = clampedPan;
      setZoomRatio(clampedRatio);
      setPan(clampedPan);
    },
    [clampPanForRatio, maxZoomRatio]
  );

  const zoomAroundClientPoint = useCallback(
    (
      nextRatioRaw: number,
      clientX: number,
      clientY: number,
      extraPanX = 0,
      extraPanY = 0
    ) => {
      const el = viewportRef.current;
      const oldRatio = zoomRatioRef.current;
      const oldPan = panRef.current;
      const clampedRatio = Math.min(
        maxZoomRatio,
        Math.max(MIN_ZOOM_RATIO, nextRatioRaw)
      );

      if (!el || clampedRatio <= MIN_ZOOM_RATIO + FIT_SNAP_EPSILON) {
        commitZoomState(MIN_ZOOM_RATIO, { x: 0, y: 0 });
        return;
      }

      const rect = el.getBoundingClientRect();
      const offsetX = clientX - (rect.left + rect.width / 2);
      const offsetY = clientY - (rect.top + rect.height / 2);
      const ratioFactor = clampedRatio / oldRatio;

      const nextX =
        offsetX - (offsetX - oldPan.x) * ratioFactor + extraPanX;
      const nextY =
        offsetY - (offsetY - oldPan.y) * ratioFactor + extraPanY;

      commitZoomState(clampedRatio, { x: nextX, y: nextY });
    },
    [commitZoomState, maxZoomRatio]
  );

  const resetToFit = useCallback(() => {
    commitZoomState(MIN_ZOOM_RATIO, { x: 0, y: 0 });
  }, [commitZoomState]);

  // Direct desktop mouse wheel / trackpad scroll-to-zoom (non-passive so modal never scrolls behind)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !activeSrc) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const rawDelta =
        e.deltaMode === 1
          ? e.deltaY * 16
          : e.deltaMode === 2
            ? e.deltaY * 400
            : e.deltaY;
      const clampedDelta = Math.max(-180, Math.min(180, rawDelta));
      const sensitivity = e.ctrlKey ? 0.01 : 0.0028;
      const factor = Math.exp(-clampedDelta * sensitivity);
      const nextRatio = zoomRatioRef.current * factor;

      zoomAroundClientPoint(nextRatio, e.clientX, e.clientY);
    };

    el.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleNativeWheel);
    };
  }, [activeSrc, zoomAroundClientPoint]);

  // Mobile two-finger pinch-to-zoom & single-finger pan (non-passive for native-feel pinch)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !activeSrc) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.max(1, getTouchDistance(t1, t2));
        const mid = getTouchMidpoint(t1, t2);
        touchGestureRef.current = {
          mode: "pinch",
          startDist: dist,
          startRatio: zoomRatioRef.current,
          lastMidX: mid.x,
          lastMidY: mid.y,
        };
        setPinching(true);
        return;
      }

      if (
        e.touches.length === 1 &&
        zoomRatioRef.current > MIN_ZOOM_RATIO + FIT_SNAP_EPSILON
      ) {
        const t = e.touches[0];
        touchGestureRef.current = {
          mode: "pan",
          startX: t.clientX,
          startY: t.clientY,
          originX: panRef.current.x,
          originY: panRef.current.y,
        };
      } else {
        touchGestureRef.current = null;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      const gesture = touchGestureRef.current;
      if (!gesture) return;

      if (e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.max(1, getTouchDistance(t1, t2));
        const mid = getTouchMidpoint(t1, t2);

        if (gesture.mode !== "pinch") {
          touchGestureRef.current = {
            mode: "pinch",
            startDist: dist,
            startRatio: zoomRatioRef.current,
            lastMidX: mid.x,
            lastMidY: mid.y,
          };
          setPinching(true);
          return;
        }

        const nextRatio = gesture.startRatio * (dist / gesture.startDist);
        const dx = mid.x - gesture.lastMidX;
        const dy = mid.y - gesture.lastMidY;
        gesture.lastMidX = mid.x;
        gesture.lastMidY = mid.y;

        zoomAroundClientPoint(nextRatio, mid.x, mid.y, dx, dy);
        return;
      }

      if (
        e.touches.length === 1 &&
        gesture.mode === "pan" &&
        zoomRatioRef.current > MIN_ZOOM_RATIO + FIT_SNAP_EPSILON
      ) {
        e.preventDefault();
        const t = e.touches[0];
        commitZoomState(zoomRatioRef.current, {
          x: gesture.originX + (t.clientX - gesture.startX),
          y: gesture.originY + (t.clientY - gesture.startY),
        });
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        touchGestureRef.current = null;
        setPinching(false);
        return;
      }

      // Transition smoothly from 2-finger pinch down to 1-finger pan if still zoomed
      if (
        e.touches.length === 1 &&
        zoomRatioRef.current > MIN_ZOOM_RATIO + FIT_SNAP_EPSILON
      ) {
        const t = e.touches[0];
        touchGestureRef.current = {
          mode: "pan",
          startX: t.clientX,
          startY: t.clientY,
          originX: panRef.current.x,
          originY: panRef.current.y,
        };
        setPinching(false);
      } else if (e.touches.length < 2) {
        touchGestureRef.current = null;
        setPinching(false);
      }
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: false });
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    el.addEventListener("touchend", handleTouchEnd);
    el.addEventListener("touchcancel", handleTouchEnd);

    return () => {
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [activeSrc, commitZoomState, zoomAroundClientPoint]);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (zoomRatioRef.current <= MIN_ZOOM_RATIO + FIT_SNAP_EPSILON) {
        // Inspect closely around the clicked point: at least 2x fit or 100% native pixels
        const targetRatio = Math.max(2, fitScale > 0 ? 1 / fitScale : 2);
        zoomAroundClientPoint(targetRatio, e.clientX, e.clientY);
      } else {
        resetToFit();
      }
    },
    [fitScale, resetToFit, zoomAroundClientPoint]
  );

  // Desktop mouse click-and-drag panning while zoomed
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (
        e.pointerType !== "mouse" ||
        e.button !== 0 ||
        zoomRatioRef.current <= MIN_ZOOM_RATIO + FIT_SNAP_EPSILON
      ) {
        return;
      }
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      mouseDragRef.current = {
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        originX: panRef.current.x,
        originY: panRef.current.y,
      };
      setDragging(true);
    },
    []
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      e.preventDefault();
      commitZoomState(zoomRatioRef.current, {
        x: drag.originX + (e.clientX - drag.clientX),
        y: drag.originY + (e.clientY - drag.clientY),
      });
    },
    [commitZoomState]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = mouseDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      mouseDragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setDragging(false);
    },
    []
  );

  if (!activeSrc) {
    if (healing) {
      return (
        <div className="flex w-full max-w-md flex-col items-center gap-2.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-8 py-12 text-center">
          <ArenaIcon name="Asterisk" size={16} />
          <p className="text-xs text-arena-fg-muted">
            Fetching image from Are.na…
          </p>
        </div>
      );
    }

    const nonNativeFormat = isNonBrowserNativeImageFormat(mimeType, src);

    return (
      <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-8 py-12 text-center">
        <div className="flex items-center gap-2 text-arena-fg-muted">
          <ArenaIcon name="Asterisk" size={16} />
          {chipLabel && (
            <span className="arena-mono-axis border border-arena-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-arena-fg">
              {chipLabel}
            </span>
          )}
        </div>
        <p className="arena-wrap-anywhere text-sm font-medium text-arena-fg">
          {title || "Image block"}
        </p>
        <p className="text-xs text-arena-fg-muted">
          {nonNativeFormat
            ? "This browser cannot render this format inline. Original bytes are preserved losslessly."
            : "Image could not be loaded right now. Try reloading or opening the original."}
        </p>
        {mimeType && (
          <p className="arena-mono-axis text-[11px] text-arena-fg-subtle">
            {mimeType}
          </p>
        )}
        <div className="mt-1 flex flex-wrap items-center justify-center gap-4 text-xs">
          <button
            type="button"
            onClick={handleManualRetry}
            className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg hover:underline"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
          {arenaUrl && (
            <a
              href={arenaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-arena-fg-muted hover:text-arena-fg hover:underline"
            >
              <span>Open on Are.na</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
          {downloadUrl && (
            <a
              href={downloadUrl}
              download={title || undefined}
              className="inline-flex items-center gap-1.5 text-arena-fg-muted hover:text-arena-fg hover:underline"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download original</span>
            </a>
          )}
        </div>
      </div>
    );
  }

  const computedMp =
    megapixels ??
    (effectiveWidth && effectiveHeight
      ? Number(((effectiveWidth * effectiveHeight) / 1_000_000).toFixed(1))
      : null);

  const prefixParts = [
    effectiveWidth && effectiveHeight
      ? `${effectiveWidth} × ${effectiveHeight}`
      : null,
    computedMp && computedMp >= 0.1 ? `${computedMp} MP` : null,
  ].filter((part): part is string => Boolean(part));

  const normalizedMime = mimeType?.split(";")[0]?.trim() || null;
  const formattedSize = formatFileSize(fileSizeBytes);
  const suffixParts = [
    isAnimated ? "Animated" : null,
    chipLabel && chipLabel !== "JPG" && chipLabel !== "PNG" ? chipLabel : null,
    normalizedMime,
    formattedSize,
  ].filter((part): part is string => Boolean(part));

  const hdStatus = revealState.status;
  const isHdRevealed = hdStatus === "instant" || hdStatus === "revealed";
  const hasKnownDimensions = Boolean(effectiveWidth && effectiveHeight);
  const distinctPreviewSrc =
    !isSvgAsset && !previewFailed && previewSrc && previewSrc !== activeSrc && !isSvgImageUrl(previewSrc)
      ? previewSrc
      : null;
  const fallbackBlurSrc =
    !isSvgAsset && !distinctPreviewSrc && !previewFailed && blurSrc && blurSrc !== activeSrc && !isSvgImageUrl(blurSrc)
      ? blurSrc
      : null;
  const activePreviewLayerSrc = distinctPreviewSrc ?? fallbackBlurSrc;
  const isBlurOnlyPreview = Boolean(fallbackBlurSrc && !distinctPreviewSrc);
  const showPreviewLayer =
    !isSvgAsset &&
    revealState.previewMounted &&
    !isZoomed &&
    (Boolean(activePreviewLayerSrc) || hasKnownDimensions);
  const previewDrivesFlow =
    !hasKnownDimensions &&
    hdStatus === "loading" &&
    Boolean(activePreviewLayerSrc) &&
    !isZoomed;

  return (
    <div className="flex w-full min-w-0 flex-col items-center gap-2.5">
      {/* Borderless Gesture-Driven Image Stage (scroll to zoom on desktop, pinch to zoom on mobile) */}
      <div
        ref={viewportRef}
        onDoubleClick={handleDoubleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        title={
          isZoomed
            ? "Scroll or pinch to zoom · Drag to pan · Double-click to fit"
            : "Scroll or pinch to zoom · Double-click to inspect"
        }
        className={cn(
          "relative flex w-full items-center justify-center overflow-hidden select-none",
          isZoomed
            ? cn(
                "touch-none h-[calc(50dvh-4.5rem)] min-[521px]:h-[calc(100dvh-13rem)]",
                dragging ? "cursor-grabbing" : "cursor-grab"
              )
            : "touch-pan-y max-[520px]:max-h-[calc(50dvh-4.5rem)] min-[521px]:max-h-[calc(100dvh-13rem)] cursor-zoom-in"
        )}
      >
        <div
          className={cn(
            "relative flex items-center justify-center",
            isZoomed
              ? "h-full w-full"
              : isSvgAsset
                ? "h-[calc(50dvh-4.5rem)] w-full max-w-full min-[521px]:h-[min(68dvh,680px)] min-[521px]:max-h-[calc(100dvh-13rem)]"
                : "max-w-full max-[520px]:max-h-[calc(50dvh-4.5rem)] min-[521px]:max-h-[calc(100dvh-13rem)]"
          )}
        >
          {/* Cached preview / frosted blur layer shown on Frame 0 while HD decodes */}
          {showPreviewLayer && (
            <div
              aria-hidden="true"
              onTransitionEnd={() => {
                if (isHdRevealed) {
                  setRevealState((prev) =>
                    prev.url === activeSrc
                      ? { ...prev, previewMounted: false }
                      : prev
                  );
                }
              }}
              className={cn(
                "pointer-events-none flex items-center justify-center overflow-hidden transition-opacity duration-[260ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                previewDrivesFlow ? "relative" : "absolute inset-0",
                !activePreviewLayerSrc && "bg-arena-surface/55",
                isHdRevealed ? "opacity-0" : "opacity-100"
              )}
            >
              {activePreviewLayerSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={activePreviewLayerSrc}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  decoding={
                    activePreviewLayerSrc.startsWith("data:") ? "sync" : "async"
                  }
                  referrerPolicy="no-referrer"
                  onError={() => setPreviewFailed(true)}
                  className={cn(
                    "pointer-events-none object-contain",
                    previewDrivesFlow
                      ? "max-[520px]:max-h-[calc(50dvh-4.5rem)] w-auto max-w-full min-[521px]:max-h-[calc(100dvh-13rem)]"
                      : "h-full w-full",
                    isBlurOnlyPreview && "blur-[14px] saturate-[1.05] opacity-95"
                  )}
                />
              ) : null}
            </div>
          )}

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            src={activeSrc}
            alt={alt}
            width={!isZoomed && !isSvgAsset && effectiveWidth ? effectiveWidth : undefined}
            height={!isZoomed && !isSvgAsset && effectiveHeight ? effectiveHeight : undefined}
            draggable={false}
            decoding="async"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            onLoad={(e) => {
              const img = e.currentTarget;
              const loadedUrl = activeSrc;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNaturalSize({
                  w: img.naturalWidth,
                  h: img.naturalHeight,
                });
              }
              void decodeImageElement(img, loadedUrl).then(() => {
                if (activeSrcRef.current !== loadedUrl) return;
                setRevealState((prev) =>
                  prev.url === loadedUrl
                    ? {
                        ...prev,
                        status:
                          prev.status === "instant" ? "instant" : "revealed",
                      }
                    : prev
                );
              });
            }}
            onError={() => {
              setFailedSrcs((prev) =>
                prev.includes(activeSrc) ? prev : [...prev, activeSrc]
              );
            }}
            style={
              isZoomed
                ? {
                    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoomRatio})`,
                    transformOrigin: "center center",
                  }
                : undefined
            }
            className={cn(
              "relative z-[1] object-contain",
              isSvgAsset
                ? "h-full w-full max-h-full max-w-full"
                : "max-[520px]:max-h-[calc(50dvh-4.5rem)] h-auto w-auto max-w-full min-[521px]:max-h-[calc(100dvh-13rem)]",
              previewDrivesFlow && "absolute inset-0 h-full w-full",
              isSvgAsset || hdStatus === "instant"
                ? "opacity-100 transition-none"
                : cn(
                    "transition-opacity duration-[240ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                    hdStatus === "revealed" ? "opacity-100" : "opacity-0"
                  ),
              isZoomed && !isSvgAsset && "will-change-transform"
            )}
          />
        </div>
      </div>

      {/* Quiet Editorial Matte Metadata & Zoom Readout (click zoom level to reset to Fit) */}
      <div
        aria-live="polite"
        className="arena-mono-axis flex w-full max-w-2xl flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-2 text-[11px] text-arena-fg-subtle tabular-nums"
      >
        {prefixParts.map((part, idx) => (
          <React.Fragment key={part}>
            {idx > 0 && <span aria-hidden="true">·</span>}
            <span>{part}</span>
          </React.Fragment>
        ))}

        {prefixParts.length > 0 && <span aria-hidden="true">·</span>}

        {isZoomed ? (
          <button
            type="button"
            onClick={resetToFit}
            title="Reset zoom to fit"
            aria-label={`Zoom ${displayPercent}%, click to reset to fit`}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-arena-fg underline decoration-arena-border-strong underline-offset-2 transition-colors hover:decoration-arena-fg focus:outline-none focus-visible:ring-1 focus-visible:ring-arena-focus tabular-nums"
          >
            <span>{displayPercent}%</span>
            <span className="font-normal text-arena-fg-muted">Reset</span>
          </button>
        ) : (
          <span aria-label={`Zoom ${displayPercent}%`} className="tabular-nums">
            {displayPercent}%
          </span>
        )}

        {suffixParts.map((part) => (
          <React.Fragment key={part}>
            <span aria-hidden="true">·</span>
            <span>{part}</span>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
