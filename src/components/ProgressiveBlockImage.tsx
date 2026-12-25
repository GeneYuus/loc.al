"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  decodeImageElement,
  hasDecodedImage,
  isSvgImageUrl,
  markDecodedImage,
} from "@/lib/image-decode-cache";
import { cn } from "@/lib/utils";

export interface ProgressiveBlockImageProps {
  src: string;
  blurSrc?: string | null;
  blurPreview?: boolean;
  alt: string;
  width?: number;
  height?: number;
  priority?: boolean;
  objectFit?: "contain" | "cover";
  containerClassName?: string;
  className?: string;
  onError?: () => void;
}

type RevealStatus = "loading" | "instant" | "revealed";

function ProgressiveBlockImageInner({
  src,
  blurSrc,
  blurPreview = true,
  alt,
  width,
  height,
  priority = false,
  objectFit = "contain",
  containerClassName,
  className,
  onError,
}: ProgressiveBlockImageProps) {
  const initiallyCached = hasDecodedImage(src);
  const isInlineBlur = Boolean(blurSrc && blurSrc.startsWith("data:"));
  const [status, setStatus] = useState<RevealStatus>(
    initiallyCached ? "instant" : "loading"
  );
  const [backdropMounted, setBackdropMounted] = useState(!initiallyCached);
  const [blurFailed, setBlurFailed] = useState(false);
  const [remoteBlurLoaded, setRemoteBlurLoaded] = useState(
    () => isInlineBlur || hasDecodedImage(blurSrc)
  );
  const imgRef = useRef<HTMLImageElement | null>(null);
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  const isSvgSrc = isSvgImageUrl(src);
  const isSvgBlur = isSvgImageUrl(blurSrc);

  // Skip fade-in completely if the browser already has this image decoded in HTTP/memory cache
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && (img.naturalWidth > 0 || isSvgSrc)) {
      markDecodedImage(src);
      setStatus("instant");
      setBackdropMounted(false);
    }
  }, [src, isSvgSrc]);

  // Ensure the frosted blur layer unmounts cleanly even when prefers-reduced-motion disables transitions
  useEffect(() => {
    if (status !== "revealed" || !backdropMounted) return;
    const timer = window.setTimeout(() => {
      setBackdropMounted(false);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [status, backdropMounted]);

  const handleLoad = () => {
    const img = imgRef.current;
    void decodeImageElement(img, src).then(() => {
      if (!activeRef.current) return;
      setStatus((prev) => (prev === "instant" ? "instant" : "revealed"));
    });
  };

  const showBlurImage = Boolean(blurSrc && !blurFailed && !isSvgBlur);
  const isRevealed = status === "revealed" || status === "instant";
  const fitClass =
    objectFit === "cover"
      ? "h-full w-full object-cover"
      : "max-h-full max-w-full object-contain";

  return (
    <div
      className={cn(
        "relative flex h-full w-full items-center justify-center overflow-hidden",
        containerClassName
      )}
    >
      {backdropMounted && (
        <div
          aria-hidden="true"
          onTransitionEnd={() => {
            if (isRevealed) {
              setBackdropMounted(false);
            }
          }}
          className={cn(
            "pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-[260ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
            showBlurImage
              ? blurPreview
                ? "bg-arena-surface/40"
                : "bg-transparent"
              : "bg-arena-surface/75",
            isRevealed ? "opacity-0" : "opacity-100"
          )}
        >
          {showBlurImage && blurSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={blurSrc}
              alt=""
              aria-hidden="true"
              decoding={isInlineBlur ? "sync" : "async"}
              referrerPolicy="no-referrer"
              onLoad={() => {
                if (!isInlineBlur) {
                  markDecodedImage(blurSrc);
                  setRemoteBlurLoaded(true);
                }
              }}
              onError={() => setBlurFailed(true)}
              className={cn(
                "pointer-events-none h-full w-full",
                blurPreview ? "blur-[14px] saturate-[1.05]" : "",
                objectFit === "cover" ? "object-cover" : "object-contain",
                isInlineBlur
                  ? blurPreview
                    ? "opacity-95"
                    : "opacity-100"
                  : cn(
                      "transition-opacity duration-[160ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                      remoteBlurLoaded
                        ? blurPreview
                          ? "opacity-95"
                          : "opacity-100"
                        : "opacity-0"
                    )
              )}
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
          "relative z-[1]",
          fitClass,
          status === "instant"
            ? "opacity-100 transition-none"
            : cn(
                "transition-opacity duration-[240ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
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
