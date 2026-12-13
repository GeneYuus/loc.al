# loc.al — Handoff (Passes 1–13, Preview Demo Fallback & Docker RAM Headroom)

## 1. Files Created & Modified Across All Passes

### Pass 1 Foundation
- `drizzle.config.ts`, `next.config.ts`, `tsconfig.json`, `metadata.json`, `.env.example`
- `src/app/layout.tsx`, `src/app/globals.css`, `src/app/api/health/route.ts`
- `src/components/ArenaIcon.tsx`, `src/components/DesignSystemSpecimen.tsx`
- `src/db/schema.ts`, `src/db/index.ts`, `src/db/migrate.ts`
- `src/lib/tokens.ts`, `src/lib/storage.ts`, `src/lib/utils.ts`
- `src/hooks/use-mobile.ts`

### Pass 2 Core Channels, Six Block Types, SSRF-Safe Scraper & Lightbox
- `src/lib/scraper.ts`, `src/lib/scraper.test.ts` (24 SSRF & oEmbed unit tests)
- `src/lib/types.ts`, `src/lib/media-url.ts`, `src/lib/api-helpers.ts`
- `src/app/api/channels/route.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/blocks/route.ts`, `src/app/api/blocks/[id]/route.ts`, `src/app/api/connections/route.ts`, `src/app/api/comments/route.ts`, `src/app/api/media/[...key]/route.ts`
- `src/hooks/use-theme.ts`, `src/hooks/use-keyboard-list-navigation.ts`
- `src/components/MarkdownProse.tsx`, `src/components/NewChannelModal.tsx`, `src/components/TopBar.tsx`, `src/components/ChannelHeader.tsx`, `src/components/BlockCard.tsx`, `src/components/ConnectPopover.tsx`, `src/components/BlockLightbox.tsx`, `src/components/AddBlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/ChannelWorkspace.tsx`
- `src/app/page.tsx`, `src/app/[username]/[slug]/page.tsx`, `src/app/block/[id]/page.tsx`, `src/app/tokens/page.tsx`

### Pass 3 Are.na API v3 Bridge (`@aredotna/sdk`) & Local Asset Mirroring
- `src/lib/arena-bridge-parser.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/arena-bridge.ts`, `src/lib/arena-bridge.test.ts` (7 parser/mapping/rate-limiter unit tests)
- `src/lib/queue.ts`, `src/worker/index.ts` (BullMQ `"arena-bridge"` queue & worker: `bridge-block`, `sync-channel`, `push-to-arena`)
- `src/app/api/bridge/inspect/route.ts`, `src/app/api/bridge/connect/route.ts`, `src/app/api/bridge/sync/route.ts`, `src/app/api/bridge/push/route.ts`
- `src/components/BridgeConnectPopover.tsx`, `src/components/BridgeWorkspace.tsx`, `src/app/bridge/page.tsx`

### Pass 4 Table View, Presentation Mode, Unified Search, Exports & Web Clipper
- `src/components/ChannelTableView.tsx`, `src/components/PresentationMode.tsx`
- `src/lib/search-query.ts`, `src/app/api/search/route.ts`, `src/components/SearchWorkspace.tsx`, `src/app/search/page.tsx`
- `src/lib/channel-export.ts`, `src/app/api/export/[slug]/route.ts` (`?format=json|html|zip`)
- `src/lib/local-api-auth.ts`, `src/lib/pass4.test.ts` (9 search/auth/export unit tests)
- `extension/manifest.json`, `extension/background.js`, `extension/popup.html`, `extension/popup.js`

### Pass 5 & Pass 6 Core UX Completion (Feed, Profile, Intercepting Lightbox)
- `src/app/api/feed/route.ts`, `src/app/api/profile/route.ts`, `src/app/api/users/[username]/route.ts`
- `src/app/[username]/page.tsx`, `src/app/@modal/default.tsx`, `src/app/@modal/(.)block/[id]/page.tsx`
- `src/components/ProfileWorkspace.tsx`, `src/components/ProfileSettingsModal.tsx`, `src/components/InterceptingBlockModal.tsx`, `src/components/LightboxNavProvider.tsx`
- `src/lib/feed-grouping.ts`, `src/lib/pass6.test.ts` (9 feed-clustering & smart-input unit tests)

### Pass 7 Jellyserve Docker Compose Integration, Tugtainer Protection & Windows Bootstrap
- `next.config.ts`, `src/db/index.ts`, `.env.example`
- `docker/Dockerfile`, `docker/entrypoint.sh`, `docker/docker-compose.snippet.yml`, `docker/.env.example`, `docker/install-jellyserve.ps1`, `DEPLOY_JELLYSERVE.md`

### Pass 8 Multi-User Optional Authentication, Per-User Encrypted Are.na Tokens & `/setup`
- **Database & Migrations**: `src/db/schema.ts` & `src/db/migrate.ts` — Extended `users`, added `user_sessions`, `arena_credentials` (AES-256-GCM encrypted `access_token_enc`), and `user_preferences`.
- **Auth, Crypto & OAuth PKCE Core**: `src/lib/crypto.ts`, `src/lib/auth.ts`, `src/lib/arena-credentials.ts`, `src/lib/arena-oauth.ts`, `src/lib/pass8.test.ts` (8 unit tests).
- **Auth & Setup APIs**: `/api/auth/*`, `/api/auth/preferences`.
- **UI**: `AuthProvider.tsx`, `GuestAuthPromptModal.tsx`, `SetupWorkspace.tsx`, `src/app/setup/page.tsx`.

### Pass 9 Full Are.na API v3.0.0 Client, Dual-Bucket Rate Limiter & ETag Cache
- `src/db/schema.ts` & `src/db/migrate.ts` — `arena_http_cache` table + index.
- `src/lib/arena-ratelimit.ts` — Dual-bucket Redis Lua + memory fallback rate limiter (`read-minute`, `write-minute`, `write-hour`) with sequential write pacing.
- `src/lib/arena-http-cache.ts` — Identity-partitioned PostgreSQL ETag & `Cache-Control` cache with LRU memory fallback.
- `src/lib/arena-v3-client.ts`, `src/app/api/bridge/ratelimit/route.ts`, `src/lib/pass9.test.ts` (9 unit tests).

### Pass 10 Bidirectional Account Sync & Archive-First Local Vault
- `src/db/schema.ts` & `src/db/migrate.ts` — Sync state/direction/run enums, `protect_from_prune`, `local_verified_sha256`, `online_pruned_at`, and `sync_runs` ledger.
- `src/lib/sync-engine.ts` — Pull Mirror + Bidirectional sync engine, conflict detection, archive-first local preservation.
- `src/lib/queue.ts` & `src/worker/index.ts` — `sync-user-pull`, `sync-user-push`, `sync-user-bidirectional`, `sync-periodic-sweep` (30-min scheduler), and 5s debounced push triggers.
- `src/app/api/sync/trigger/route.ts`, `src/app/api/sync/status/route.ts`, `src/app/api/sync/resolve/route.ts`, `src/components/SyncSettingsWorkspace.tsx`, `src/app/settings/sync/page.tsx`, `src/lib/pass10.test.ts` (4 unit tests).

### Pass 11 Online Block-Space Auto-Pruner & Permanent Local Vault
- **Schema, Migrations & Types**:
  - `src/db/schema.ts` & `src/db/migrate.ts` — Added `prune_audit_log` (`id`, `user_id`, `block_id`, `channel_id`, `arena_block_id`, `arena_connection_id`, `verified_sha256`, `online_count_before`, `online_count_after`, `pruned_at`, `restored_at`) + indexes (`prune_audit_log_user_pruned_idx`, `prune_audit_log_block_channel_idx`) and Drizzle relations.
  - `src/lib/types.ts` — Added `"auto-prune-account"` to `BridgeJobName` and added `PruneSkipReason`, `PruneCandidateItem`, `PruneAuditLogEntry`, `QuotaSummaryResponse`, `PruneDryRunResponse`, `PruneRunResponse`, `RestoreArchivedConnectionResponse`.
- **Worker-Safe Archive-First Auto-Pruner Engine (`src/lib/quota-pruner.ts`)**:
  - Zero `next/*` or `server-only` imports so `esbuild` bundles `worker.cjs` cleanly.
  - **4-Check Hard Safety Gate (`evaluatePruneSafetyGate`)**: Refuses `DELETE /v3/connections/{id}` unless (1) `auto_prune_enabled = true` AND `arena_credentials.scope = 'write'`, (2) block metadata, `arena_snapshot_json`, and local connection with `arena_connection_id` exist in PostgreSQL, (3) for `Image`/`Attachment`, `local_file_path` exists under `MEDIA_ROOT` AND live disk SHA-256 matches `local_verified_sha256` (with SSRF-safe mirror-before-prune attempt if not yet mirrored), and (4) block, connection (`is_pinned = false`), parent channel, and ALL peer channels/connections for multi-channel blocks have `protect_from_prune = false` and `is_pinned = false`.
  - **Quota Threshold & Multi-Channel Logic (`computeTargetPruneCount`, `executeAutoPrunePlan`, `runAutoPruneForUser`)**: Cross-checks local active online synced connections across all unshielded synced channels (`pull_mirror` + `bidirectional`) with `GET /v3/me` (falling back gracefully offline). When `effective_online_count >= prune_high_water` (default 185 of 200), prunes oldest eligible connections (`connected_at ASC`, at most oldest connection per multi-channel block per pass) via rate-limited `DELETE /v3/connections/{id}` down to `prune_low_water` (default 160), marking local connections `online_pruned_at = now()`, `sync_state = 'archived_local_only'`, and logging every prune in `prune_audit_log` without ever deleting local rows or `/data/media` files.
  - **One-Click Restore (`restoreArchivedConnectionToArena`)**: Re-pushes `archived_local_only` blocks back to Are.na (reconnecting or re-uploading local `/data/media` bytes via 3-step presigned S3 if the remote block was garbage-collected), clears `online_pruned_at`, sets `protect_from_prune = true` on both block and connection, and stamps `restored_at` on `prune_audit_log`.
- **BullMQ Worker & Quota/Prune/Restore APIs**:
  - `src/lib/queue.ts` & `src/worker/index.ts` — Registered `auto-prune-account` job (`enqueueAutoPruneAccount`) and automatically runs `runAutoPruneForUser` before and after `sync-user-push` and after `sync-user-bidirectional`.
  - `src/app/api/sync/quota/route.ts` — Authenticated `GET` returning active online count, remote `/v3/me` cross-check, thresholds, rate-limit budget, next eligible queue, and prune audit log.
  - `src/app/api/sync/prune/dry-run/route.ts` — Authenticated same-origin `POST` evaluating all 4 safety gates and returning exact eligible & skipped candidates without writing to Are.na.
  - `src/app/api/sync/prune/run/route.ts` — Authenticated same-origin `POST` requiring `{ confirmedAfterDryRun: true }` from the Dry-Run Preview modal before executing `runAutoPruneForUser`.
  - `src/app/api/sync/restore/[connectionId]/route.ts` — Authenticated same-origin `POST` invoking `restoreArchivedConnectionToArena`.
- **UI Upgrades**:
  - `src/components/SyncSettingsWorkspace.tsx` — Added Online Block-Space Quota meter (`effective / cap` with Low-Water & High-Water threshold ticks), editable Auto-Prune toggle + Cap / High-Water / Low-Water form (wired to `PATCH /api/auth/preferences`), **Preview Oldest Blocks to Prune (Dry Run)** modal with explicit confirmation button, **Prune Audit Log** table with one-click Restore, and upgraded Archived Local-Only Vault restore to call `/api/sync/restore/[connectionId]`.
  - `src/components/BlockLightbox.tsx` — Added **Shield from Auto-Prune** toggle (`PATCH /api/blocks/[id]`), quiet `Shielded` & `Archived locally` metadata indicators, and wired **Restore to Are.na** directly to `/api/sync/restore/[connectionId]`.
  - `src/components/ChannelHeader.tsx` — Aligned Settings toggle label to **Shield from Auto-Prune** and displays quiet `Shielded from Auto-Prune` indicator in the channel metadata line when enabled.
- **Tests**:
  - `src/lib/pass11.test.ts` — 5 unit/integration tests verifying refusal on missing `/data/media` file or tampered live SHA-256, refusal when disabled or read-only, strict exclusion of pinned/shielded/multi-channel-shielded items, mirror-before-prune recovery, oldest-first pruning down to `prune_low_water` with 100% local row & disk preservation, and snapshot/threshold math.

### Passes 12–13, `loc.al` Standardization, `.loc-al-demo/` Preview Fallback & RAM Budgets
- **Preview Demo Directory Fallback (auto-disabled whenever `DATABASE_URL` or `PGHOST` is configured)**:
  - `src/lib/demo-mode.ts` — Environment detection (`hasConfiguredPostgresEnv`, `isDemoModeEnabled`, `resolveEffectiveMediaRoot`, `getDemoRuntimeStatus`) and bounded interactive preview caps (`DEMO_MAX_UPLOAD_BYTES = 2 MB`, `DEMO_MAX_CHANNELS = 40`, `DEMO_MAX_BLOCKS = 200`, `DEMO_MAX_COMMENTS_PER_BLOCK = 50`).
  - `src/lib/demo-store.ts` — Atomic JSON store (`.loc-al-demo/store.json`) with in-memory cache; auto-seeds `@local`, 4 sample channels, 13 blocks covering all 6 `BlockType` values (`Image`, `Text`, `Link`, `Attachment`, `Media`, `Channel`), real sanitized SVG/Markdown files stored under `.loc-al-demo/media/sha256/...`, 17 cross-channel connections, 3 comments, and 3 ephemeral Discovery items; full bounded CRUD, search, feed, discovery, profile, and export helpers.
  - `src/lib/storage.ts` — `getMediaRoot()` delegates to `resolveEffectiveMediaRoot()` (explicit `MEDIA_ROOT` -> writable `/data/media` -> `.loc-al-demo/media`), skips `sharp` rasterization for `image/svg+xml` in demo mode, and preserves strict path confinement (`resolveMediaPath()`).
  - `src/lib/demo-fallback.test.ts` — 4 unit tests covering Postgres env isolation, media fallback + path-traversal defense, auto-seeding of all 6 block types + disk media integrity, and atomic reload persistence.
  - `.gitignore`, `.dockerignore` — Exclude `.loc-al-demo/` from git and Docker build contexts.
  - API fast paths wired for preview: `/api/health`, `/api/media/[...key]`, `/api/auth/me`, `/api/auth/preferences`, `/api/profile`, `/api/users/[username]`, `/api/feed`, `/api/feed/discovery`, `/api/feed/discovery/load-more`, `/api/discovery/connect`, `/api/discovery/cache`, `/api/discovery/cache/clear`, `/api/channels`, `/api/channels/[slug]`, `/api/blocks`, `/api/blocks/[id]`, `/api/connections`, `/api/comments`, `/api/search`, `/api/export/[slug]`, `/api/arena/notifications`, `/api/arena/groups`, `/api/arena/following`, `/api/arena/feed`, `/api/sync/status`, `/api/sync/quota`, `/api/bridge/ratelimit`, `/api/bridge/sync`.
- **Dual Preview & Docker RAM Configuration**:
  - `scripts/run-next-build.mjs` & `package.json` — Cross-platform Next.js build launcher defaulting to `--max-old-space-size=1152` on memory-constrained preview containers while respecting caller `NODE_OPTIONS` (4096 MB default in Docker).
  - `next.config.ts` — Added `optimizePackageImports: ['@aredotna/icons', 'lucide-react', 'motion']`, `productionBrowserSourceMaps: false`, `webpackMemoryOptimizations: true`, and gated single-CPU / cacheless mode to non-Docker preview builds (`LOCAL_DOCKER_BUILD !== 'true'`).
  - `docker/Dockerfile` — Added `ARG NODE_BUILD_HEAP_MB=4096`, `ENV LOCAL_DOCKER_BUILD=true`, `ENV NODE_OPTIONS="--max-old-space-size=${NODE_BUILD_HEAP_MB}"` in `builder`, and `ENV NODE_OPTIONS="--max-old-space-size=2048"` in `runner`.
  - `docker/docker-compose.snippet.yml`, `docker/install-jellyserve.ps1`, `docker/.env.example`, `.env.example` — Raised `arena-local` container memory limit from `1500M` to configurable `${ARENA_LOCAL_MEMORY_LIMIT:-4G}` (with `512M` reservation), passed `NODE_BUILD_HEAP_MB: "${ARENA_LOCAL_BUILD_HEAP_MB:-4096}"` and `NODE_OPTIONS: "${ARENA_LOCAL_NODE_OPTIONS:---max-old-space-size=2048}"`, and preserved forward-slash Windows bind mounts and `dev.quenary.tugtainer.protected: "true"` labels.

- **Pass 14 — Permanent Preview Build Stability, Classic Are.na Discovery/Modal Redesign & Live Preview PAT Sync**:
  - **Build & Runtime Memory Pipeline Hardening**:
    - `scripts/run-next-dev.mjs` — Heap-capped dev server launcher (`--max-old-space-size=768`, `NEXT_TELEMETRY_DISABLED=1`) preventing idle dev server RSS bloat inside 4 GB / 0 swap preview containers.
    - `scripts/run-next-build.mjs` — Preview builds now run strict `tsc --noEmit` sequentially FIRST (`768 MB` cap) so it exits and releases RAM before Webpack starts, build into an isolated `.next-build` directory (never corrupting the live dev server's `.next/`), skip duplicate in-build typechecking (`SKIP_NEXT_TYPECHECK=true`), and automatically delete `.next-build` on exit to reclaim memory-backed tmpfs RAM. Docker builds (`LOCAL_DOCKER_BUILD=true`) retain full `output: 'standalone'`, `.next`, and `4096 MB` heap.
    - `next.config.ts` — Gated `output: 'standalone'` strictly to `LOCAL_DOCKER_BUILD === 'true'`, added `distDir` override (`NEXT_DIST_DIR`), honored `SKIP_NEXT_TYPECHECK=true` for sequential builds, constrained preview prerendering to single worker (`staticGenerationMaxConcurrency: 1`, `staticGenerationMinPagesPerWorker: 100`), and removed `motion` from `optimizePackageImports` and `transpilePackages`.
    - `eslint.config.mjs`, `.gitignore`, `.dockerignore` — Excluded `.next/**`, `.next-build/**`, `.loc-al-demo/**`, `dist-runtime/**`, `docker/**`, `extension/**`, and `scripts/**` from ESLint scanning and git/Docker contexts.
    - `package.json` — Removed unused `firebase-tools`, `@google/genai`, and `motion`; wired `"dev": "node scripts/run-next-dev.mjs"`.
    - `src/components/DesignSystemSpecimen.tsx`, `src/components/NewChannelModal.tsx`, `src/components/ProfileSettingsModal.tsx` — Replaced `motion/react` wrappers with native CSS containers.
  - **Live Preview Are.na PAT Sync Engine & Routes**:
    - `src/lib/demo-arena-cred.ts` — Server-only AES-256-GCM encrypted PAT store (`saveDemoArenaPat`, `clearDemoArenaPat`, `getDemoArenaConnectionSummary`, `getDemoArenaResolvedToken`, `resetDemoArenaCredForTests`), optionally persisting ciphertext only when `SESSION_ENCRYPTION_KEY` is set (never plaintext, never browser storage).
    - `src/lib/demo-arena-sync.ts` — Live Are.na API v3 pull engine (`runDemoArenaSync`, `getDemoSyncRuns`, `resetDemoSyncRunsForTests`) syncing up to 12 recent channels (24 blocks each) + live feed activity into `.loc-al-demo/store.json`.
    - `src/lib/demo-mode.ts`, `src/lib/demo-store.ts`, `src/lib/media-url.ts`, `src/lib/arena-credentials.ts` — Raised demo caps (`60` channels / `400` blocks), added safe `http:`/`https:` passthrough in `toMediaUrl` (blocking `javascript:`/`data:`), wired live PAT resolution in demo mode, and added idempotent `upsertDemoArenaChannelAndBlocks`, `cacheDemoDiscoveryBlocks`, `connectDemoBridgedBlock`, and `getDemoSyncStatsAndChannels`.
    - Wired live Are.na PAT routes in demo mode: `/api/auth/arena/pat`, `/api/auth/arena`, `/api/sync/trigger`, `/api/sync/status`, `/api/sync/quota`, `/api/feed/discovery/load-more`, `/api/arena/feed`, `/api/arena/notifications`, `/api/arena/groups`, `/api/arena/following`, `/api/bridge/inspect`, `/api/bridge/connect`.
  - **Classic Are.na Archival Minimalism UI & Exact Full-Viewport Modals**:
    - `src/components/ArenaConnectModal.tsx` — 1-click PAT paste -> live verification -> immediate pull sync modal (`max-h-[90dvh] overflow-y-auto`).
    - `src/components/BlockLightbox.tsx` — Rebuilt exact Are.na edge-to-edge full-viewport (`100dvh × 100dvw`) split modal (`md:` side-by-side borderless stage + fixed-width right rail, full-width `Connect →` above unboxed Connections list, unified stepping for local vault and ephemeral Discovery items, render-time state reset satisfying `react-hooks/set-state-in-effect`).
    - `src/components/DiscoveryFeedPanel.tsx` — Archival hairline utility bar (zero telemetry boxes, zero sparkle icons, zero corner source pills), clean 1:1 museum grid, unified `BlockLightbox` stepping on every tile, and 1-click `ArenaConnectModal`.
    - `src/components/HomeWorkspace.tsx`, `src/components/TopBar.tsx`, `src/components/SetupWorkspace.tsx`, `src/components/SyncSettingsWorkspace.tsx`, `src/components/ConnectPopover.tsx`, `src/components/GuestAuthPromptModal.tsx` — Clean underline tabs (`Feed`, `Discovery`, `Channels`), unboxed inline filters, viewport-clamped dialogs, and 1-click PAT connect/sync from every workspace entry point.
  - **Tests**:
    - `src/lib/demo-fallback.test.ts` — Expanded to 7 tests adding encrypted preview PAT roundtrip/no-plaintext-on-disk verification, safe remote `toMediaUrl` scheme validation, and idempotent Are.na channel/block upsert + discovery caching.
- **Pass 15 (Exact Are.na Frosted Modals, Draggable Resize Split & Responsive Home/Explore Feed)**:
  - **Shared Frosted Modal Backdrop (`@aredotna/tokens` single source of truth)**:
    - `src/app/globals.css` — Added `.arena-modal-backdrop` utility inside `@layer utilities` referencing `--arena-bg-light` and `--arena-blur-1` (`blur(15px)`), preserving single-source tokens across Light, Dark, Dawn, and Dusk themes.
    - `src/components/NewChannelModal.tsx`, `src/components/ArenaConnectModal.tsx`, `src/components/ProfileSettingsModal.tsx`, `src/components/GuestAuthPromptModal.tsx`, `src/components/SyncSettingsWorkspace.tsx` — Unified every app modal on `.arena-modal-backdrop` with `--arena-radius-1` and `--arena-shadow-1` over frosted page backdrops.
    - `src/components/ConnectPopover.tsx` — Replaced `max-w-[calc(100vw-2rem)]` with `max-w-full box-border` to prevent horizontal overflow inside narrow containers.
  - **Exact Are.na Block Lightbox (`520px` Breakpoint + Draggable Resize + Desktop Inset / Mobile Full-Bleed)**:
    - `src/components/BlockLightbox.tsx` — Eliminated all `100dvw`/`100vw`/`w-screen` usages; switched desktop/mobile split breakpoint to `520px` (`max-[520px]` stacked / `min-[521px]` horizontal split); added floating inset frosted desktop modal (`p-5`, click-outside backdrop dismissal) and full-bleed mobile modal with top-left `× < >` control bar; added SSR-safe `useSyncExternalStore` draggable `1px` resize divider (`280px–560px` clamp, `350px` default, `15px` pointer hit target, keyboard & double-click reset, persisted to `localStorage["loc-al-block-sidebar-width"]`); rebuilt right rail with `<dl>` metadata, bordered `[ Connect → ]` + `···` overflow menu (`Edit details`, `Permalink`, `Shield`, `Push to Are.na`, `Delete`), equal-width `Connections [N]` | `Comments` underline tabs, bordered visibility-colored connection rows, and mobile safe-area bottom clearance.
  - **Exact Are.na Responsive Home, Explore & Mobile Bottom Dock**:
    - `src/components/TopBar.tsx` — Redesigned desktop bar (`min-[521px]`) to whisper-quiet `[ArenaLogo] Search loc.al`, `New channel +`, quiet `Bridge`/`Groups`/notifications bell, and circular profile/settings orb; added fixed mobile bottom navigation dock (`max-[520px]`: Home logo, Search, `+`, Profile avatar orb with upward-anchored menu sheet) with safe-area bottom padding.
    - `src/components/HomeWorkspace.tsx` — Replaced legacy underline tabs with Are.na's exact `loc.al / Feed · Explore · Profile` breadcrumb header, wired `?mode=explore`, `?mode=discovery`, and `?tab=channels` query compatibility, and added mobile bottom dock clearance.
    - `src/components/DiscoveryFeedPanel.tsx` — Rebuilt Explore with desktop vertical `View` (`All`, `Channels`, `Blocks`) / `Sort` (`Recently updated`, `Random`) hairline filter rails (`min-[521px]`), mobile stacked hairline + check-circle surface filter buttons (`max-[520px]`), and mixed square grid (1px-bordered centered Channel cards + borderless `object-contain` uncropped Block tiles with centered muted captions and full lightbox stepping).

---

## 2. Verified Routes & Exports

- **Pages (live-checked HTTP 200 in preview)**: `/`, `/?mode=explore`, `/?mode=discovery`, `/[username]` (`/local`), `/[username]/[slug]` (`/local/brutalist-archival-grids`), `/block/[id]` (plus intercepting modal `@modal/(.)block/[id]`), `/bridge`, `/search`, `/groups`, `/notifications`, `/setup`, `/settings`, `/settings/sync`, `/tokens`
- **APIs**:
  - Core (live-checked HTTP 200 in demo preview): `/api/health`, `/api/auth/me`, `/api/feed`, `/api/feed/discovery`, `/api/sync/status`, `/api/profile`, `/api/users/[username]`, `/api/channels`, `/api/channels/[slug]`, `/api/blocks`, `/api/blocks/[id]`, `/api/connections`, `/api/comments`, `/api/media/[...key]`, `/api/search`, `/api/export/[slug]`
  - Auth & Preferences: `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`, `/api/auth/arena/pat`, `/api/auth/arena`, `/api/auth/arena/start`, `/api/auth/arena/callback`, `/api/auth/preferences`
  - Are.na Bridge, Mirror & Rate Limits: `/api/bridge/inspect`, `/api/bridge/connect`, `/api/bridge/sync`, `/api/bridge/push`, `/api/bridge/ratelimit`, `/api/arena/feed`, `/api/arena/following`, `/api/arena/groups`, `/api/arena/notifications`
  - Discovery & Sync/Pruner: `/api/feed/discovery/load-more`, `/api/discovery/connect`, `/api/discovery/cache`, `/api/discovery/cache/clear`, `/api/sync/trigger`, `/api/sync/status`, `/api/sync/resolve`, `/api/sync/quota`, `/api/sync/prune/dry-run`, `/api/sync/prune/run`, `/api/sync/restore/[connectionId]`

---

## 3. Exact Verification Outputs (Pass 15)

- **Viewport Width Grep (`grep -rnE "100dvw|100vw|w-screen" src/`)**: **0 matches** (`EXIT=1`).
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (`TSC_OK`).
- **Unit & Integration Tests (`bun test src/lib/*.test.ts`)**: **95 pass, 0 fail** across 11 files in `676.00ms`.
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `node scripts/run-next-build.mjs`)**: `Build succeeded - the applet is compiled`.
- **Live Headless Chromium Viewport Verification (`playwright-cli` on `http://127.0.0.1:3000/?mode=explore`)**:
  - `1280px`: `scrollWidth=1280` (`noOverflow=true`), desktop header visible, mobile dock hidden, `backdropFilter="blur(15px)"`, floating inset desktop `BlockLightbox` (`insetDesktop=true`), resize divider visible (`asideWidth=350` -> resized via keyboard to `366` and persisted `412px` across reload), rail bounds `minLeft=863`, `maxRight=1235` (`boundsOk=true`).
  - `768px`: `scrollWidth=768` (`noOverflow=true`), desktop header visible, mobile dock hidden, `frameLeft=20`, `frameTop=20`, resize divider visible, `asideW=366`, rail bounds `minLeft=401`, `maxRight=727` (`boundsOk=true`).
  - `520px`: `scrollWidth=520` (`noOverflow=true`), desktop header hidden, mobile bottom dock visible, edge-to-edge mobile `BlockLightbox` (`frameLeft=0`, `frameTop=0`), resize divider hidden, rail bounds `minLeft=16`, `maxRight=504` (`boundsOk=true`).
  - `430px`: `scrollWidth=430` (`noOverflow=true`), mobile bottom dock visible, `frameLeft=0`, resize divider hidden, rail bounds `minLeft=16`, `maxRight=414` (`boundsOk=true`).
  - `360px`: `scrollWidth=360` (`noOverflow=true`), mobile bottom dock visible, `frameLeft=0`, resize divider hidden, `h2="Local-First Vault Principles"` (`h2Left=16`), rail bounds `minLeft=16`, `maxRight=344` (`boundsOk=true`).

---

## 4. Unresolved Items & Host-Only Next Steps

1. **Host-Only Deployment Verification (on `media-server` / `D:\Jellyserve`)**:
   - When deploying on Windows Docker Desktop, set `ARENA_LOCAL_MEMORY_LIMIT` (default `4G`; raise to `6G` or `8G` in `D:\Jellyserve\.env` if desired) and verify `docker compose -f D:/Jellyserve/docker-compose.yml up -d --build arena-db arena-redis arena-local`.
   - Docker builds set `LOCAL_DOCKER_BUILD=true`, keeping full `output: 'standalone'` and `esbuild` worker/migration bundles intact. Once `DATABASE_URL` and `MEDIA_ROOT=/data/media` are active, `.loc-al-demo/` automatically disables and PostgreSQL 17, Redis 7, and `/data/media` take over.
