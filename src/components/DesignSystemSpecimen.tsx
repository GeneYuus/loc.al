"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { Check, Copy, RefreshCw, Search } from "lucide-react";
import {
  ARENA_ICON_METADATA,
  ArenaIcon,
  type ArenaIconMeta,
  type ArenaIconName,
} from "@/components/ArenaIcon";
import { useTheme } from "@/hooks/use-theme";
import {
  ARENA_PALETTE_MODES,
  COLORS,
  FONT_SIZES,
  MONOCHROME_SCALE_KEYS,
  RADII,
  SPACE,
  getVisibilityTokens,
  type ChannelVisibility,
} from "@/lib/tokens";
import { cn } from "@/lib/utils";

type IconCategoryFilter = "All" | ArenaIconMeta["category"];

interface HealthState {
  status: "idle" | "checking" | "ok" | "error";
  message: string;
}

const SAMPLE_GRID_BLOCKS: ReadonlyArray<{
  id: string;
  blockType: "Image" | "Text" | "Link" | "Attachment" | "Media" | "Channel";
  origin: "local" | "arena_bridged";
  title: string;
  excerpt: string;
  meta: string;
  visibility?: ChannelVisibility;
}> = [
  {
    id: "blk-text",
    blockType: "Text",
    origin: "local",
    title: "Index Notes on Archival Permanence",
    excerpt:
      "Every connected image and attachment is mirrored to SHA-256 content-addressed disk storage so local channels remain intact offline.",
    meta: "Markdown · 148 bytes",
  },
  {
    id: "blk-image",
    blockType: "Image",
    origin: "arena_bridged",
    title: "Monochrome Grid Study 01",
    excerpt: "sha256/9f/9f84…c21a.png · WebP thumbnail 600px max edge",
    meta: "1600 × 1200 · Deduplicated",
  },
  {
    id: "blk-link",
    blockType: "Link",
    origin: "local",
    title: "Are.na API v3 Specification",
    excerpt: "https://api.are.na/v3 — server-side bridge with strict outbound URL validation.",
    meta: "api.are.na · Bridged reference",
  },
  {
    id: "blk-attachment",
    blockType: "Attachment",
    origin: "local",
    title: "catalog-monograph-2026.pdf",
    excerpt: "Validated by PDF magic bytes (%PDF-) before atomic write to /data/media.",
    meta: "application/pdf · 2.4 MB",
  },
  {
    id: "blk-media",
    blockType: "Media",
    origin: "arena_bridged",
    title: "Lecture Recording Excerpt",
    excerpt: "Audio/video container verified via ISO BMFF / MPEG frame headers.",
    meta: "audio/mpeg · 04:18",
  },
  {
    id: "blk-channel",
    blockType: "Channel",
    origin: "local",
    title: "Vernacular Typography",
    excerpt: "Nested channel block linked via blocks.linked_channel_id.",
    meta: "Closed channel · 18 blocks",
    visibility: "closed",
  },
];

const VISIBILITY_ICON_MAP: Record<ChannelVisibility, ArenaIconName> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

const ICON_CATEGORIES: readonly IconCategoryFilter[] = [
  "All",
  "Brand",
  "Visibility",
  "Action",
  "Membership",
];

export function DesignSystemSpecimen() {
  const { theme, setTheme } = useTheme();
  const [selectedVisibility, setSelectedVisibility] =
    useState<ChannelVisibility>("open");
  const [iconQuery, setIconQuery] = useState("");
  const [iconCategory, setIconCategory] = useState<IconCategoryFilter>("All");
  const [copiedIcon, setCopiedIcon] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthState>({
    status: "idle",
    message: "PostgreSQL check ready via /api/health",
  });

  const runHealthCheck = async () => {
    setHealth({ status: "checking", message: "Querying PostgreSQL..." });
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      const payload = (await response.json()) as {
        status?: string;
        db?: string;
        latencyMs?: number;
        error?: string;
      };
      if (response.ok && payload.status === "ok") {
        const latencyLabel =
          typeof payload.latencyMs === "number"
            ? ` (${payload.latencyMs} ms)`
            : "";
        setHealth({
          status: "ok",
          message: `Connected to PostgreSQL${latencyLabel}`,
        });
      } else {
        setHealth({
          status: "error",
          message: payload.error || "Database unreachable (HTTP 503)",
        });
      }
    } catch {
      setHealth({
        status: "error",
        message: "Unable to reach /api/health endpoint",
      });
    }
  };

  const handleCopyImport = async (meta: ArenaIconMeta) => {
    const importStatement = `import ${meta.componentName} from "${meta.importPath}";`;
    try {
      await navigator.clipboard.writeText(importStatement);
      setCopiedIcon(meta.name);
      window.setTimeout(() => {
        setCopiedIcon((current) => (current === meta.name ? null : current));
      }, 1800);
    } catch {
      setCopiedIcon(meta.name);
      window.setTimeout(() => {
        setCopiedIcon((current) => (current === meta.name ? null : current));
      }, 1800);
    }
  };

  const activePalette = COLORS[theme];
  const visibilityTokens = useMemo(() => getVisibilityTokens(theme), [theme]);
  const activeVisibility = visibilityTokens[selectedVisibility];

  const filteredIcons = useMemo(() => {
    const q = iconQuery.trim().toLowerCase();
    return ARENA_ICON_METADATA.filter((item) => {
      const matchesCategory =
        iconCategory === "All" || item.category === iconCategory;
      const matchesQuery =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.componentName.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q);
      return matchesCategory && matchesQuery;
    });
  }, [iconQuery, iconCategory]);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-arena-border bg-arena-bg">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-4">
          <Link
            href="/"
            className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap text-base font-medium tracking-tight text-arena-fg"
          >
            <ArenaIcon name="ArenaLogo" size={14} label="loc.al" />
            <span>loc.al</span>
          </Link>

          <nav
            aria-label="Design system sections"
            className="hidden items-center gap-6 text-sm text-arena-fg-muted md:flex"
          >
            <a
              href="#tokens"
              className="shrink-0 whitespace-nowrap transition-colors hover:text-arena-fg"
            >
              Tokens
            </a>
            <a
              href="#visibility"
              className="shrink-0 whitespace-nowrap transition-colors hover:text-arena-fg"
            >
              Visibility
            </a>
            <a
              href="#grid"
              className="shrink-0 whitespace-nowrap transition-colors hover:text-arena-fg"
            >
              Block Grid
            </a>
            <a
              href="#icons"
              className="shrink-0 whitespace-nowrap transition-colors hover:text-arena-fg"
            >
              Icons
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <div
              role="group"
              aria-label="Preview Are.na palette"
              className="inline-flex items-center gap-0.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-0.5"
            >
              {ARENA_PALETTE_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setTheme(mode)}
                  className={cn(
                    "cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 py-1 text-xs capitalize transition-colors",
                    theme === mode
                      ? "border border-arena-border bg-arena-bg font-medium text-arena-fg"
                      : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                  )}
                >
                  {mode}
                </button>
              ))}
            </div>
            <Link
              href="/settings"
              className="hidden shrink-0 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong sm:inline-flex"
            >
              Settings
            </Link>
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-[1440px] px-6 py-12 md:py-16">
        {/* Hero Section */}
        <section className="border-b border-arena-border pb-12">
          <div className="max-w-2xl space-y-5">
            <p className="text-xs text-arena-fg-muted">
              Self-hosted visual research archive · Pass 1 Foundation
            </p>
            <h1 className="text-balance text-3xl font-medium tracking-tight text-arena-fg md:text-5xl">
              A quiet, permanent home for channels and blocks.
            </h1>
            <p className="max-w-prose text-base leading-relaxed text-arena-fg-secondary">
              loc.al pairs Are.na&apos;s official monochrome design tokens and
              icons with a PostgreSQL 17 relational graph and SHA-256
              content-addressed disk storage designed for offline resilience.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="button"
                onClick={runHealthCheck}
                disabled={health.status === "checking"}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-sm font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RefreshCw
                  className={cn(
                    "h-3.5 w-3.5",
                    health.status === "checking" &&
                      "animate-spin motion-reduce:animate-none"
                  )}
                  aria-hidden="true"
                />
                <span>Check database health</span>
              </button>

              <p
                role="status"
                aria-live="polite"
                className={cn(
                  "text-sm",
                  health.status === "ok" && "text-arena-open-fg",
                  health.status === "error" && "text-arena-private-fg",
                  (health.status === "idle" || health.status === "checking") &&
                    "text-arena-fg-muted"
                )}
              >
                {health.message}
              </p>
            </div>
          </div>

          <dl className="mt-10 grid grid-cols-2 gap-6 border-t border-arena-border pt-6 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-arena-fg-muted">Database schema</dt>
              <dd className="arena-mono-axis mt-1 text-sm text-arena-fg">
                5 tables · GIN tsvector
              </dd>
            </div>
            <div>
              <dt className="text-xs text-arena-fg-muted">Media storage</dt>
              <dd className="arena-mono-axis mt-1 text-sm text-arena-fg">
                SHA-256 · WebP 600px
              </dd>
            </div>
            <div>
              <dt className="text-xs text-arena-fg-muted">Token source</dt>
              <dd className="arena-mono-axis mt-1 text-sm text-arena-fg">
                @aredotna/tokens
              </dd>
            </div>
            <div>
              <dt className="text-xs text-arena-fg-muted">Icon source</dt>
              <dd className="arena-mono-axis mt-1 text-sm text-arena-fg">
                {ARENA_ICON_METADATA.length} verified icons
              </dd>
            </div>
          </dl>
        </section>

        {/* Section 1: Monochrome Token Scale */}
        <section id="tokens" className="border-b border-arena-border py-12">
          <div className="mb-8 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-xl font-medium tracking-tight text-arena-fg">
                Monochrome Token Scale
              </h2>
              <p className="mt-1 text-sm text-arena-fg-muted">
                Active palette resolved directly from{" "}
                <span className="arena-mono-axis">COLORS.{theme}</span> in{" "}
                <span className="arena-mono-axis">@aredotna/tokens</span>.
              </p>
            </div>
            <p className="arena-mono-axis text-xs text-arena-fg-muted">
              1px hairline borders · radius {RADII[1]} · base grid gap{" "}
              {SPACE[4]}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
            {MONOCHROME_SCALE_KEYS.map((key) => {
              const hex = String(activePalette[key]);
              return (
                <div key={key} className="space-y-2">
                  <div
                    className="h-20 w-full rounded-[var(--arena-radius-1)] border border-arena-border"
                    style={{ backgroundColor: hex }}
                    aria-label={`${key} swatch ${hex}`}
                  />
                  <div className="space-y-0.5">
                    <p className="arena-mono-axis text-xs font-medium text-arena-fg">
                      {key}
                    </p>
                    <p className="arena-mono-axis text-xs text-arena-fg-muted">
                      {hex}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-10 grid gap-8 border-t border-arena-border pt-8 md:grid-cols-2">
            <div>
              <h3 className="text-sm font-medium text-arena-fg">
                Spacing Scale
              </h3>
              <dl className="mt-4 divide-y divide-arena-border border-t border-arena-border text-xs">
                {(["nudge", 1, 2, 3, 4, 5, 6] as const).map((step) => (
                  <div
                    key={String(step)}
                    className="flex items-center justify-between py-2.5"
                  >
                    <dt className="arena-mono-axis text-arena-fg-muted">
                      SPACE[{String(step)}]
                    </dt>
                    <dd className="flex items-center gap-3">
                      <span
                        className="inline-block h-2 bg-arena-fg-subtle"
                        style={{ width: SPACE[step] }}
                        aria-hidden="true"
                      />
                      <span className="arena-mono-axis w-10 text-right text-arena-fg">
                        {SPACE[step]}
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            <div>
              <h3 className="text-sm font-medium text-arena-fg">
                Typography Scale (Areal Variable)
              </h3>
              <dl className="mt-4 divide-y divide-arena-border border-t border-arena-border">
                {([1, 2, 3, 4, 5, 6] as const).map((step) => (
                  <div
                    key={step}
                    className="flex items-baseline justify-between gap-4 py-2.5"
                  >
                    <dt className="arena-mono-axis shrink-0 text-xs text-arena-fg-muted">
                      FONT_SIZES[{step}] · {FONT_SIZES[step]}
                    </dt>
                    <dd
                      className="truncate text-arena-fg"
                      style={{ fontSize: FONT_SIZES[step] }}
                    >
                      Research Archive
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        {/* Section 2: Semantic Channel Visibility */}
        <section id="visibility" className="border-b border-arena-border py-12">
          <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-xl font-medium tracking-tight text-arena-fg">
                Semantic Channel Visibility
              </h2>
              <p className="mt-1 text-sm text-arena-fg-muted">
                Every visibility state pairs its semantic color with an explicit
                text label and official icon.
              </p>
            </div>

            <div
              role="group"
              aria-label="Inspect channel visibility state"
              className="inline-flex shrink-0 items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-1"
            >
              {(["open", "closed", "private"] as const).map((vis) => {
                const isActive = selectedVisibility === vis;
                return (
                  <button
                    key={vis}
                    type="button"
                    onClick={() => setSelectedVisibility(vis)}
                    className={cn(
                      "cursor-pointer whitespace-nowrap rounded-[2px] px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                      isActive
                        ? "bg-arena-bg text-arena-fg border border-arena-border"
                        : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                    )}
                  >
                    {vis}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-5 md:grid-cols-3">
            {(["open", "closed", "private"] as const).map((vis) => {
              const token = visibilityTokens[vis];
              const isSelected = selectedVisibility === vis;
              const visibilityClass =
                vis === "open"
                  ? "arena-channel-open"
                  : vis === "closed"
                    ? "arena-channel-closed"
                    : "arena-channel-private";

              return (
                <button
                  key={vis}
                  type="button"
                  onClick={() => setSelectedVisibility(vis)}
                  className={cn(
                    "cursor-pointer rounded-[var(--arena-radius-1)] border p-6 text-left transition-colors",
                    visibilityClass,
                    isSelected && "ring-1 ring-current"
                  )}
                >
                  <div className="flex items-center justify-between gap-4">
                    <span className="inline-flex items-center gap-2 text-sm font-medium">
                      <ArenaIcon name={VISIBILITY_ICON_MAP[vis]} size={15} />
                      <span>{token.label} Channel</span>
                    </span>
                    <span className="arena-mono-axis text-xs opacity-80">
                      {vis}
                    </span>
                  </div>
                  <p className="mt-3 text-sm leading-relaxed opacity-90">
                    {token.description}
                  </p>
                  <div className="arena-mono-axis mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-current/20 pt-3 text-xs opacity-80">
                    <span>bg {token.bg}</span>
                    <span aria-hidden="true">·</span>
                    <span>border {token.border}</span>
                    <span aria-hidden="true">·</span>
                    <span>fg {token.fg}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-muted">
            <span>
              Selected token aliases for{" "}
              <strong className="font-medium text-arena-fg">
                {activeVisibility.label}
              </strong>
              :
            </span>
            <span className="arena-mono-axis text-arena-fg-secondary">
              {activeVisibility.aliasKeys.bg} ({activeVisibility.bg}) ·{" "}
              {activeVisibility.aliasKeys.border} ({activeVisibility.border}) ·{" "}
              {activeVisibility.aliasKeys.fg} ({activeVisibility.fg})
            </span>
          </div>
        </section>

        {/* Section 3: 1:1 Square Block Grid */}
        <section id="grid" className="border-b border-arena-border py-12">
          <div className="mb-8 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <h2 className="text-xl font-medium tracking-tight text-arena-fg">
                1:1 Square Block Grid
              </h2>
              <p className="mt-1 text-sm text-arena-fg-muted">
                Responsive square block geometry matching the six PostgreSQL{" "}
                <span className="arena-mono-axis">block_type</span> values.
              </p>
            </div>
            <p className="arena-mono-axis text-xs text-arena-fg-muted">
              .arena-block-grid · .arena-block-cell
            </p>
          </div>

          <div className="arena-block-grid">
            {SAMPLE_GRID_BLOCKS.map((block) => (
              <article key={block.id} className="group flex flex-col">
                <div
                  className={cn(
                    "arena-block-cell flex flex-col justify-between p-5",
                    block.visibility === "closed" && "arena-channel-closed"
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-arena-fg-muted">
                    <span>
                      {block.blockType} ·{" "}
                      {block.origin === "local" ? "Local" : "Bridged"}
                    </span>
                    {block.blockType === "Channel" ? (
                      <ArenaIcon name="Closed" size={14} />
                    ) : (
                      <ArenaIcon
                        name="Asterisk"
                        size={11}
                        className="opacity-50"
                      />
                    )}
                  </div>

                  <p className="line-clamp-5 text-sm leading-relaxed text-arena-fg-secondary">
                    {block.excerpt}
                  </p>

                  <p className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                    {block.meta}
                  </p>
                </div>

                <div className="mt-2.5 space-y-0.5">
                  <h3 className="truncate text-sm font-medium text-arena-fg">
                    {block.title}
                  </h3>
                  <p className="text-xs text-arena-fg-muted">
                    {block.blockType} block
                  </p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Section 4: Verified @aredotna/icons Registry */}
        <section id="icons" className="py-12">
          <div className="mb-8 flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h2 className="text-xl font-medium tracking-tight text-arena-fg">
                Verified @aredotna/icons Wrapper
              </h2>
              <p className="mt-1 text-sm text-arena-fg-muted">
                All {ARENA_ICON_METADATA.length} icons verified directly in{" "}
                <span className="arena-mono-axis">
                  node_modules/@aredotna/icons/dist
                </span>
                . Select any tile to copy its exact import.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={iconQuery}
                  onChange={(e) => setIconQuery(e.target.value)}
                  placeholder="Filter icons..."
                  aria-label="Filter icons"
                  className="w-48 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg py-1.5 pr-3 pl-8 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                />
              </div>

              <div
                role="group"
                aria-label="Filter icons by category"
                className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-1"
              >
                {ICON_CATEGORIES.map((category) => (
                  <button
                    key={category}
                    type="button"
                    onClick={() => setIconCategory(category)}
                    className={cn(
                      "cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 py-1 text-xs font-medium transition-colors",
                      iconCategory === category
                        ? "border border-arena-border bg-arena-bg text-arena-fg"
                        : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                    )}
                  >
                    {category}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredIcons.length === 0 ? (
            <div className="rounded-[var(--arena-radius-1)] border border-arena-border py-12 text-center text-sm text-arena-fg-muted">
              No icons match &ldquo;{iconQuery}&rdquo;.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
              {filteredIcons.map((meta) => {
                const isCopied = copiedIcon === meta.name;
                return (
                  <button
                    key={meta.name}
                    type="button"
                    onClick={() => handleCopyImport(meta)}
                    className="group flex aspect-square cursor-pointer flex-col justify-between rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-4 text-left transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                  >
                    <div className="flex items-center justify-between text-xs text-arena-fg-muted">
                      <span>{meta.category}</span>
                      {isCopied ? (
                        <Check
                          className="h-3.5 w-3.5 text-arena-open-fg"
                          aria-hidden="true"
                        />
                      ) : (
                        <Copy
                          className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-70"
                          aria-hidden="true"
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-center py-4 text-arena-fg">
                      <ArenaIcon name={meta.name} size={24} />
                    </div>

                    <div className="space-y-0.5">
                      <p className="arena-mono-axis truncate text-xs font-medium text-arena-fg">
                        {isCopied ? "Copied import" : meta.componentName}
                      </p>
                      <p className="arena-mono-axis text-xs text-arena-fg-muted">
                        {meta.intrinsicWidth}×{meta.intrinsicHeight}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-arena-border">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 py-6 text-xs text-arena-fg-muted">
          <p>loc.al · Self-hosted visual research archive</p>
          <p className="arena-mono-axis">
            PostgreSQL 17 · Drizzle ORM · Content-Addressed Media Store
          </p>
        </div>
      </footer>
    </div>
  );
}
