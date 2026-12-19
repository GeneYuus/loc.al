"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, Grid, Minus, Plus, RotateCcw } from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { cn } from "@/lib/utils";

export interface ZoomPanImageStageProps {
  src: string;
  fallbackSrc?: string | null;
  downloadUrl?: string | null;
  alt: string;
  title?: string | null;
  mimeType?: string | null;
  knownWidth?: number | null;
  knownHeight?: number | null;
  megapixels?: number | null;
  isAnimated?: boolean;
  chipLabel?: string | null;
  onZoomStateChange?: (zoomed: boolean) => void;
}

const MIN_MANUAL_SCALE = 0.25;
const MAX_MANUAL_SCALE = 8;

function clampScale(scale: number): number {
  return Math.min(MAX_MANUAL_SCALE, Math.max(MIN_MANUAL_SCALE, scale));
}

export function ZoomPanImageStage({
  src,
  fallbackSrc,
  downloadUrl,
  alt,
  title,
  mimeType,
  knownWidth,
  knownHeight,
  megapixels,
  isAnimated = false,
  chipLabel,
  onZoomStateChange,
}: ZoomPanImageStageProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [failedSrcs, setFailedSrcs] = useState<string[]>([]);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(
    knownWidth && knownHeight ? { w: knownWidth, h: knownHeight } : null
  );
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: 800,
    h: 600,
  });

  // Reset state cleanly whenever the image source changes
  const [prevSrc, setPrevSrc] = useState(src);
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [pixelScale, setPixelScale] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [pixelated, setPixelated] = useState(false);
  const [dragging, setDragging] = useState(false);

  if (prevSrc !== src) {
    setPrevSrc(src);
    setFailedSrcs([]);
    setNaturalSize(
      knownWidth && knownHeight ? { w: knownWidth, h: knownHeight } : null
    );
    setZoomMode("fit");
    setPixelScale(1);
    setPan({ x: 0, y: 0 });
    setPixelated(false);
    setDragging(false);
  }

  const dragStartRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    originX: number;
    originY: number;
  } | null>(null);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const activeSrc = !failedSrcs.includes(src)
    ? src
    : fallbackSrc && !failedSrcs.includes(fallbackSrc)
      ? fallbackSrc
      : null;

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

  const displayedScale = zoomMode === "fit" ? fitScale : pixelScale;
  const isZoomed = zoomMode === "manual";
  const displayPercent = Math.max(1, Math.round(displayedScale * 100));

  useEffect(() => {
    onZoomStateChange?.(isZoomed);
  }, [isZoomed, onZoomStateChange]);

  const resetToFit = useCallback(() => {
    setZoomMode("fit");
    setPixelScale(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const applyPresetScale = useCallback((scale: number) => {
    setZoomMode("manual");
    setPixelScale(clampScale(scale));
    setPan({ x: 0, y: 0 });
  }, []);

  const stepZoom = useCallback(
    (factor: number) => {
      const base = zoomMode === "fit" ? fitScale : pixelScale;
      const next = clampScale(base * factor);
      if (Math.abs(next - fitScale) < 0.04 && next <= fitScale) {
        resetToFit();
        return;
      }
      setZoomMode("manual");
      setPixelScale(next);
    },
    [fitScale, pixelScale, resetToFit, zoomMode]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!e.ctrlKey && !e.metaKey && zoomMode === "fit") return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      stepZoom(factor);
    },
    [stepZoom, zoomMode]
  );

  const handleDoubleClick = useCallback(() => {
    if (zoomMode === "fit") {
      // If image already fits at >= 95% of actual pixels, jump to 200% for inspection
      applyPresetScale(fitScale >= 0.95 ? 2 : 1);
    } else {
      resetToFit();
    }
  }, [applyPresetScale, fitScale, resetToFit, zoomMode]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (zoomMode !== "manual" || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStartRef.current = {
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        originX: pan.x,
        originY: pan.y,
      };
      setDragging(true);
    },
    [pan.x, pan.y, zoomMode]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragStartRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      e.preventDefault();
      setPan({
        x: drag.originX + (e.clientX - drag.clientX),
        y: drag.originY + (e.clientY - drag.clientY),
      });
    },
    []
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragStartRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragStartRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setDragging(false);
    },
    []
  );

  if (!activeSrc) {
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
          This browser cannot render this format inline. Original bytes are preserved losslessly.
        </p>
        {mimeType && (
          <p className="arena-mono-axis text-[11px] text-arena-fg-subtle">
            {mimeType}
          </p>
        )}
        {downloadUrl && (
          <a
            href={downloadUrl}
            download={title || undefined}
            className="mt-1 inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Download original</span>
          </a>
        )}
      </div>
    );
  }

  const computedMp =
    megapixels ??
    (effectiveWidth && effectiveHeight
      ? Number(((effectiveWidth * effectiveHeight) / 1_000_000).toFixed(1))
      : null);

  return (
    <div className="flex w-full min-w-0 flex-col items-center gap-2.5">
      {/* Interactive Stage */}
      <div
        ref={viewportRef}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        title={
          zoomMode === "fit"
            ? "Double-click to inspect at 100% pixels"
            : "Drag to pan · Double-click to fit"
        }
        className={cn(
          "relative flex w-full items-center justify-center overflow-hidden select-none",
          zoomMode === "manual"
            ? cn(
                "h-[calc(50dvh-4.5rem)] min-[521px]:h-[calc(100dvh-10.5rem)] border border-arena-border bg-arena-surface/40",
                dragging ? "cursor-grabbing" : "cursor-grab"
              )
            : "max-[520px]:max-h-[calc(50dvh-4.5rem)] min-[521px]:max-h-[calc(100dvh-10.5rem)] cursor-zoom-in"
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={activeSrc}
          alt={alt}
          draggable={false}
          decoding="async"
          fetchPriority="high"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNaturalSize({
                w: img.naturalWidth,
                h: img.naturalHeight,
              });
            }
          }}
          onError={() => {
            setFailedSrcs((prev) =>
              prev.includes(activeSrc) ? prev : [...prev, activeSrc]
            );
          }}
          style={
            zoomMode === "manual" && effectiveWidth && effectiveHeight
              ? {
                  width: `${Math.round(effectiveWidth * pixelScale)}px`,
                  height: `${Math.round(effectiveHeight * pixelScale)}px`,
                  maxWidth: "none",
                  maxHeight: "none",
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
                  imageRendering:
                    pixelated && pixelScale >= 1.5 ? "pixelated" : "auto",
                }
              : zoomMode === "manual"
                ? {
                    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${pixelScale})`,
                    imageRendering:
                      pixelated && pixelScale >= 1.5 ? "pixelated" : "auto",
                  }
                : undefined
          }
          className={cn(
            zoomMode === "fit"
              ? "max-[520px]:max-h-[calc(50dvh-4.5rem)] w-auto max-w-full object-contain min-[521px]:max-h-[calc(100dvh-10.5rem)]"
              : "shrink-0 will-change-transform"
          )}
        />
      </div>

      {/* Quiet Editorial Matte Inspection Controls */}
      <div className="flex w-full max-w-2xl flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-2 text-[11px] text-arena-fg-muted">
        <div
          role="group"
          aria-label="Image zoom controls"
          className="inline-flex items-center border border-arena-border bg-arena-bg"
        >
          <button
            type="button"
            onClick={resetToFit}
            aria-pressed={zoomMode === "fit"}
            className={cn(
              "cursor-pointer px-2 py-1 text-[11px] transition-colors",
              zoomMode === "fit"
                ? "bg-arena-surface font-medium text-arena-fg"
                : "text-arena-fg-muted hover:text-arena-fg"
            )}
          >
            Fit
          </button>
          {[1, 2, 4].map((preset) => {
            const active =
              zoomMode === "manual" && Math.abs(pixelScale - preset) < 0.01;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => applyPresetScale(preset)}
                aria-pressed={active}
                className={cn(
                  "arena-mono-axis cursor-pointer border-l border-arena-border px-2 py-1 text-[11px] transition-colors",
                  active
                    ? "bg-arena-surface font-medium text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                {preset * 100}%
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => stepZoom(1 / 1.35)}
            aria-label="Zoom out"
            className="cursor-pointer border-l border-arena-border px-1.5 py-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
          >
            <Minus className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => stepZoom(1.35)}
            aria-label="Zoom in"
            className="cursor-pointer border-l border-arena-border px-1.5 py-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
          {zoomMode === "manual" && pixelScale >= 1.5 && (
            <button
              type="button"
              onClick={() => setPixelated((p) => !p)}
              aria-pressed={pixelated}
              title="Toggle crisp pixel-grid rendering"
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 border-l border-arena-border px-2 py-1 text-[11px] transition-colors",
                pixelated
                  ? "bg-arena-surface font-medium text-arena-fg"
                  : "text-arena-fg-muted hover:text-arena-fg"
              )}
            >
              <Grid className="h-3 w-3" aria-hidden="true" />
              <span>Pixels</span>
            </button>
          )}
          {zoomMode === "manual" && (
            <button
              type="button"
              onClick={resetToFit}
              aria-label="Reset zoom and pan"
              title="Reset view"
              className="cursor-pointer border-l border-arena-border px-1.5 py-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
          {[
            effectiveWidth && effectiveHeight
              ? `${effectiveWidth} × ${effectiveHeight}`
              : null,
            computedMp && computedMp >= 0.1 ? `${computedMp} MP` : null,
            `${displayPercent}%`,
            isAnimated ? "Animated" : null,
            chipLabel && chipLabel !== "JPG" && chipLabel !== "PNG"
              ? chipLabel
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
    </div>
  );
}
