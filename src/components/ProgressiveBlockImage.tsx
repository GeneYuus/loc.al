"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const MAX_DECODED_IMAGE_CACHE = 800;
const decodedImageUrls = new Set<string>();

function hasDecodedImage(url: string): boolean {
  return decodedImageUrls.has(url);
}

function markDecodedImage(url: string): void {
  if (!url) return;
  if (decodedImageUrls.has(url)) {
    decodedImageUrls.delete(url);
  }
  decodedImageUrls.add(url);
  while (decodedImageUrls.size > MAX_DECODED_IMAGE_CACHE) {
    const oldest = decodedImageUrls.keys().next().value;
    if (oldest === undefined) break;
    decodedImageUrls.delete(oldest);
  }
}

export interface ProgressiveBlockImageProps {
  src: string;
  blurSrc?: string | null;
  alt: string;
  width?: number;
  height?: number;
  priority?: boolean;
  className?: string;
  onError?: () => void;
}

type RevealStatus = "loading" | "instant" | "revealed";

function ProgressiveBlockImageInner({
  src,
  blurSrc,
  alt,
  width,
  height,
  priority = false,
  className,
  onError,
}: ProgressiveBlockImageProps) {
  const initiallyCached = hasDecodedImage(src);
  const [status, setStatus] = useState<RevealStatus>(
    initiallyCached ? "instant" : "loading"
  );
  const [backdropMounted, setBackdropMounted] = useState(!initiallyCached);
  const [blurFailed, setBlurFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // Skip fade-in completely if the browser already has this image decoded in HTTP/memory cache
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      markDecodedImage(src);
      setStatus("instant");
      setBackdropMounted(false);
    }
  }, [src]);

  // Ensure the frosted blur layer unmounts cleanly even when prefers-reduced-motion disables transitions
  useEffect(() => {
    if (status !== "revealed" || !backdropMounted) return;
    const timer = window.setTimeout(() => {
      setBackdropMounted(false);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [status, backdropMounted]);

  const handleLoad = () => {
    markDecodedImage(src);
    setStatus((prev) => (prev === "instant" ? "instant" : "revealed"));
  };

  const showBlurImage = Boolean(blurSrc && !blurFailed);
  const isRevealed = status === "revealed" || status === "instant";

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      {backdropMounted && (
        <div
          aria-hidden="true"
          onTransitionEnd={() => {
            if (isRevealed) {
              setBackdropMounted(false);
            }
          }}
          className={cn(
            "pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-[220ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
            showBlurImage ? "bg-arena-surface/40" : "bg-arena-surface/75",
            isRevealed ? "opacity-0" : "opacity-100"
          )}
        >
          {showBlurImage && blurSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={blurSrc}
              alt=""
              aria-hidden="true"
              decoding="sync"
              referrerPolicy="no-referrer"
              onError={() => setBlurFailed(true)}
              className="pointer-events-none h-full w-full object-contain blur-[14px] saturate-[1.05] opacity-95"
            />
          ) : null}
        </div>
      )}

      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
        fetchPriority={priority ? "high" : undefined}
        referrerPolicy="no-referrer"
        onLoad={handleLoad}
        onError={onError}
        className={cn(
          "relative z-[1] max-h-full max-w-full object-contain",
          status === "instant"
            ? "opacity-100 transition-none"
            : cn(
                "transition-opacity duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                status === "revealed" ? "opacity-100" : "opacity-0"
              ),
          className
        )}
      />
    </div>
  );
}

export const ProgressiveBlockImage = React.memo(function ProgressiveBlockImage(
  props: ProgressiveBlockImageProps
) {
  return <ProgressiveBlockImageInner key={props.src} {...props} />;
});

ProgressiveBlockImage.displayName = "ProgressiveBlockImage";
