# Pass 13 — Recency-Skewed Discovery Feed, Bounded Local Cache & Compliant Infinite Scroll

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 12 is in the project.

## Objective

Read `HANDOFF.md` first, then build a **Discovery Feed** mode on the Home page that feels like an infinite, fresh, serendipitous stream skewed toward newer content—**without violating Are.na's Acceptable Use Policy** (which prohibits automated background crawling or bulk harvesting of Are.na). Instead, combine on-demand scroll pagination, organic read-through caching with a configurable disk cap (e.g. up to 10 GB LRU cache), a recency-skewed local relevance ranker, and optional local/Miniflux discovery sources on `jellyserve_default`.

## Deliverables

1. **Ephemeral Discovery Cache & Disk Budget Manager (`src/db/schema.ts`, `src/lib/cache-budget.ts`)**
   - Separate permanent user vault storage from ephemeral discovery cache:
     - Permanent vault (`origin IN ('local', 'arena_bridged', 'arena_archived_local')` connected to any user channel) is **never evicted**.
     - Add `discovery_items` table for items encountered organically during user browsing/following or ingested from local/RSS sources: `id`, `source` (`arena_view_cache` | `miniflux_rss` | `local_folder`), `external_id`, `title`, `type`, `thumb_path`, `source_url`, `connections_count`, `published_at`, `last_shown_at`, `seen_count`, `byte_size`, `cached_at`.
   - Enforce a configurable disk cap (`DISCOVERY_CACHE_MAX_GB`, default `10`) with a daily BullMQ `discovery-cache-gc` job that evicts the oldest least-recently-used `discovery_items` thumbnails once the cache exceeds 95% of its cap (never touching permanent `/data/media` vault files).

2. **Recency-Skewed Discovery Ranker (`src/lib/feed-ranker.ts`)**
   - Implement a tunable, deterministic-per-session scoring function over eligible local + discovery items:
     - **Exponential recency decay:** `exp(-lambda * age_days)` (configurable half-life, default 14 days) so newer posts strongly outrank older ones.
     - **Connection/signal boost:** `ln(1 + connections_count)` for richer items.
     - **Novelty decay:** Penalizes items already seen in the last 24–72 hours (`last_shown_at` / `seen_count`) so the feed constantly feels fresh.
     - **Seeded random jitter:** Uses a per-session random seed so pagination stays stable during infinite scroll while refreshing produces a new serendipitous order.
   - Expose `GET /api/feed/discovery?seed=<int>&cursor=<offset>&limit=24` returning ranked items and recording lightweight view impressions (`last_shown_at`).

3. **Compliant On-Demand Are.na Discovery & Optional Jellyserve Sources**
   - **Are.na On-Demand ("Paginate, Don't Enumerate"):** Only fetch additional pages from Are.na when the user actively scrolls or clicks "Load More" (using `GET /v3/me/feed`, followed channels, or `GET /v3/search?query=*&sort=random&seed=...` when Premium)—caching the viewed thumbnails organically into `discovery_items` without any unattended background Are.na crawler.
   - **Optional Local & Miniflux Feed Adapter (`src/lib/discovery-miniflux.ts`):** Because `miniflux` already runs on the same `jellyserve_default` Docker network (`http://miniflux:8080`), add an optional Settings toggle (`MINIFLUX_URL`, `MINIFLUX_API_KEY`) that pulls recent visual links/articles from your own RSS subscriptions into `discovery_items` on a daily schedule (respecting `DISCOVERY_CACHE_MAX_GB`)—giving you a genuinely fresh, high-volume local discovery stream with zero risk to your Are.na account.

4. **Home Feed Mode Switcher & Settings UI**
   - Add a clean mode toggle at the top of `/`:
     - **Chronological** (pure Are.na reverse-chronological channel activity)
     - **Discovery** (recency-skewed weighted shuffle with infinite scroll, one-click **Connect →** to save any item permanently into a local board, and a **"Shuffle Seed"** button).
   - Add a **Discovery & Cache** panel in `/settings/sync` displaying live cache disk usage (`e.g. 2.4 GB / 10 GB`), recency half-life slider, Miniflux optional bridge settings, and a **"Clear Ephemeral Cache"** button (guaranteeing permanent vault blocks are untouched).

## Verification & Handoff

- Write unit tests for `src/lib/feed-ranker.ts` confirming:
  1. Newer items rank significantly above older items on average while still allowing controlled serendipity via seeded jitter.
  2. Recently seen items are demoted on subsequent loads.
  3. `discovery-cache-gc` evicts only `discovery_items` above `DISCOVERY_CACHE_MAX_GB` and never touches permanent `blocks` or `/data/media` vault files.
- Verify zero background cron/worker loops crawl Are.na without user action.
- Run `npx tsc --noEmit` and `npm run build`, show exact outputs, and update `HANDOFF.md`.
