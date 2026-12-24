"use client";

import React from "react";
import Link from "next/link";
import type { ChannelVisibility } from "@/lib/tokens";
import { cn } from "@/lib/utils";

const TILE_BORDER_CLASS: Record<ChannelVisibility, string> = {
  open: "border-arena-open-border hover:border-arena-open-fg group-hover:border-arena-open-fg",
  closed:
    "border-arena-closed-border hover:border-arena-fg-secondary group-hover:border-arena-fg-secondary",
  private:
    "border-arena-private-border hover:border-arena-private-fg group-hover:border-arena-private-fg",
};

const TILE_TITLE_CLASS: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-fg",
  private: "text-arena-private-fg",
};

const TILE_OWNER_CLASS: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-fg-secondary",
  private: "text-arena-private-fg",
};

const TILE_META_CLASS: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg opacity-80",
  closed: "text-arena-fg-muted opacity-80",
  private: "text-arena-private-fg opacity-80",
};

export interface ArenaChannelTilePrefetchHandlers {
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface ArenaChannelTileProps {
  title: string;
  ownerLabel: string;
  blockCount?: number | null;
  visibility?: ChannelVisibility;
  subtitle?: string | null;
  href?: string;
  prefetchHandlers?: ArenaChannelTilePrefetchHandlers;
  className?: string;
}

function ArenaChannelTileInner({
  title,
  ownerLabel,
  blockCount,
  visibility = "closed",
  subtitle,
  href,
  prefetchHandlers,
  className,
}: ArenaChannelTileProps) {
  const normalizedVisibility: ChannelVisibility =
    visibility === "open" || visibility === "private" ? visibility : "closed";

  const surfaceClass = cn(
    "flex aspect-square h-full w-full flex-col items-center justify-center rounded-[var(--arena-radius-1)] border bg-arena-bg p-6 text-center transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
    TILE_BORDER_CLASS[normalizedVisibility],
    className
  );

  const content = (
    <>
      <h3
        className={cn(
          "arena-wrap-anywhere line-clamp-3 text-[19px] font-normal leading-snug tracking-tight min-[521px]:text-[21px]",
          TILE_TITLE_CLASS[normalizedVisibility]
        )}
      >
        {title}
      </h3>
      <div className="mt-2.5 max-w-full space-y-0.5 text-[13px]">
        <p
          className={cn(
            "truncate font-medium",
            TILE_OWNER_CLASS[normalizedVisibility]
          )}
        >
          by {ownerLabel}
        </p>
        {typeof blockCount === "number" && (
          <p
            className={cn(
              "arena-mono-axis text-xs",
              TILE_META_CLASS[normalizedVisibility]
            )}
          >
            {blockCount} {blockCount === 1 ? "block" : "blocks"}
          </p>
        )}
        {subtitle && (
          <p
            className={cn(
              "truncate text-xs",
              TILE_META_CLASS[normalizedVisibility]
            )}
          >
            {subtitle}
          </p>
        )}
      </div>
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        onPointerEnter={prefetchHandlers?.onPointerEnter}
        onPointerLeave={prefetchHandlers?.onPointerLeave}
        onFocus={prefetchHandlers?.onFocus}
        onBlur={prefetchHandlers?.onBlur}
        className={surfaceClass}
      >
        {content}
      </Link>
    );
  }

  return <div className={surfaceClass}>{content}</div>;
}

export const ArenaChannelTile = React.memo(ArenaChannelTileInner);
ArenaChannelTile.displayName = "ArenaChannelTile";
