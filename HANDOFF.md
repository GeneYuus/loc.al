# loc.al — Handoff (Passes 1–19, Preview Demo Fallback & Jellyserve Docker Deployment)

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

- **Pass 16 (Canonical `loc.al` Naming Sweep, Notifications Dropdown & Alignment Fixes, Fresh Jellyserve Stack & GitHub Update Flow)**:
  - **UI Popover & Multi-Column Alignment Fixes**:
    - `src/components/TopBar.tsx` — Fixed Notifications dropdown collapsing inside the 28px bell button wrapper (removed `max-w-[calc(100%-1rem)]`, rendering cleanly at `w-80 sm:w-[22rem]` / `352px`).
    - `src/components/BlockLightbox.tsx` — Cleaned up `···` overflow menu width classes (`w-48 min-w-[176px]`).
    - `src/components/SettingsWorkspace.tsx` — Aligned `Default Channel View` (`Grid`/`Table`) and `Grid Density` (`Comfortable`/`Compact`) button baselines using `flex flex-col justify-between gap-3`, and added mobile bottom-dock clearance on `<main>`.
    - `src/components/SetupWorkspace.tsx` & `src/components/SyncSettingsWorkspace.tsx` — Added mobile bottom-dock clearance, aligned preference columns, and renamed Are.na OAuth popup window target to `loc-al-arena-oauth`.
  - **Package, Metadata & Extension Naming**:
    - `package.json` (`"name": "loc.al"`), `metadata.json` (`"name": "loc.al"`), `extension/background.js` (`MENU_ID = "loc-al-save-to-channel"`), `extension/popup.js` (`SETTINGS_KEY = "locAlSettings"` with one-time fallback migration from `localnaSettings`).
  - **Backwards-Compatible Runtime Keys, Cookies, Headers & Singletons (`src/`)**:
    - `src/app/layout.tsx` & `src/hooks/use-theme.ts` (`loc-al-theme` / `loc-al-theme-change`, reading legacy `localna-theme` fallback).
    - `src/lib/auth-policy.ts`, `src/lib/auth.ts`, `src/lib/local-api-auth.ts` (`loc_al_session` with `localna_session` read fallback and dual logout clearing; `LOCAL_API_KEY` preferred over `LOCAL_NA_API_KEY`).
    - `src/lib/arena-oauth.ts` (`loc_al_arena_oauth_nonce`, `__locAlArenaOAuthStates`), `src/lib/arena-http-cache.ts` (`X-Loc-Al-Cache`, `__locAlArenaHttpCacheStore`), `src/lib/arena-ratelimit.ts` (`loc-al:arena:rl:`, `__locAlArenaRateLimiter`), `src/lib/channel-export.ts` (`loc-al-channel`), `src/lib/crypto.ts` (`__locAlEphemeral*`), `src/lib/queue.ts` (`__locAlArenaBridgeQueue`, `loc-al-*` schedulers), `src/db/index.ts` & `src/lib/demo-mode.ts` (`loc_al` user/DB, `LOC_AL_DB_PASSWORD` with `ARENA_DB_PASSWORD` fallback, `__locAlPool`/`__locAlDb`).
  - **Fresh Jellyserve Docker Stack, One-Command GitHub Updater & Optional GHCR Workflow**:
    - `docker/docker-compose.snippet.yml`, `docker/entrypoint.sh`, `docker/.env.example`, `.env.example`, `docker/install-jellyserve.ps1`, `DEPLOY_JELLYSERVE.md` — Standardized on `D:/Jellyserve/loc.al`, `loc-al-db`/`loc-al-redis`/`loc-al`, `loc_al` DB/user, `dev.quenary.tugtainer.protected: "true"`, `4G` RAM limit, auto-generated secrets, and `LOC_AL_IMAGE` override.
    - `docker/update-jellyserve.ps1` (**NEW**) — One-command GitHub updater supporting both local `git pull --ff-only` + targeted `loc-al` rebuild and `-PullImage` GHCR pulls with `/api/health` + Tugtainer checks.
    - `.github/workflows/docker-publish.yml` (**NEW**) — Optional GitHub Actions workflow publishing `ghcr.io/<owner>/loc.al:latest` and `sha-<short>`.
  - **Tests**: Updated `src/lib/pass4.test.ts`, `src/lib/pass8.test.ts`, `src/lib/pass9.test.ts`, `src/lib/pass10.test.ts`, `src/lib/pass11.test.ts`, `src/lib/demo-fallback.test.ts`.

- **Pass 17 (Exact Are.na `/feed` Visual Parity, Centered 315px Flex Grid & 5-Slot Mobile Bottom Bar)**:
  - **Live Are.na Activity Grouping (`src/lib/unified-feed.ts`, `src/lib/arena-mirror.ts`)**:
    - Added `ARENA_ACTIVITY_GROUP_WINDOW_MS` (30 minutes) and `groupArenaActivities(activities)` collapsing consecutive live Are.na activities by the same `actor.slug` targeting the same `targetChannel.slug` + `ownerSlug` within 30 minutes into a single `ArenaActivityGroup` (`blocks[]`, `connectedCount`, `actor`, `targetChannel`, `latestCreatedAt`, deduplicated block IDs), while keeping single-block and comment activities distinct.
    - Updated `mergeUnifiedFeedItems` to merge local groups and grouped `ArenaActivityGroup` entries newest-first while preserving backwards-compatible `arena:${id}` keys and re-exports in `src/lib/arena-mirror.ts`.
  - **Exact Are.na Breadcrumb Header & Centered 315px Flex-Wrap Feed (`src/components/HomeWorkspace.tsx`, `src/components/BlockLightbox.tsx`, `src/components/DiscoveryFeedPanel.tsx`)**:
    - Rebuilt the home header with full-bleed padding (`px-[65px] py-[35px] max-[520px]:p-[15px]`), `1px` `bg-arena-surface` hairline separator, bold `1.75rem` (`1.2rem` mobile) breadcrumb switcher (`loc.al / Feed • Explore • Channels • Profile`) with `2px` `22.5deg` slash and `5px` dot separators, and quiet inline right-side controls (`All · Network · My Activity` + `Connect Are.na` / `@handle · Sync`). Removed the guest "Explore Public Channels" strip for pure Are.na `/feed` parity.
    - Unified local groups and grouped live Are.na network activities on Are.na's exact centered section rhythm (`divide-y divide-arena-surface`, centered `1.5rem` headline + `0.78125rem` timestamp + `35px` spacer + centered `flex-wrap` grid of `315px` square cells with `border-arena-surface-subtle` and centered `35px` caption footers). Removed legacy `overflow-x-auto` strips and `h-28 w-28` horizontal Are.na rows.
    - Added ownership-safe routing for remote Are.na actors/channels (linking to `/[owner]/[slug]` only when truly mirrored under that owner, otherwise `/bridge?q=...` — never under your own username) and wired every Are.na network feed card to open `BlockLightbox` in modal mode with `←`/`→` cluster stepping and `/api/bridge/connect` saving.
    - Aligned `DiscoveryFeedPanel.tsx` ("Explore") padding, responsive grid proportions (`minmax(260px, 1fr)` desktop, 2-up `minmax(150px, 1fr)` on `<= 520px`), and centered `35px` caption footers; added a `78px` mobile bottom spacer inside `<main>`.
  - **Desktop 55px Fixed Top Bar & Are.na 5-Slot Mobile Bottom Bar (`src/components/TopBar.tsx`)**:
    - Updated desktop (`> 520px`) header to fixed `55px` height with matching `55px` spacer and live `/` keyboard shortcut + hint inside `Search loc.al`.
    - Upgraded mobile (`<= 520px`) chrome to hide the desktop top bar and render Are.na's fixed 5-slot bottom navigation dock (`Home`, `Search`, `+`, `Notifications` count pill -> `/notifications`, `Account` avatar orb -> upward quick-menu sheet) over a soft transparent-to-`--arena-bg` bottom gradient fade mask with safe-area padding.
  - **Tests**: Added `src/lib/pass17.test.ts` (5 unit tests covering 30-minute clustering, window split, actor/channel/owner split, comment & standalone handling, block deduplication, and unified newest-first merge/filtering).

- **Pass 18 (Other Are.na Users' Account-Owned Sync, Ownership Repair, Quota Fix & Usability Separation)**:
  - **Ownership Attribution, Policy & Capability Flags**:
    - `src/lib/types.ts` — Added `BlockOwnership`, `DiscoveryScope`, `OwnershipRepairResult`; extended `BlockSummary` (`ownership`, `canEdit`, `canDelete`, `canShield`, `canPushToArena`), `ChannelSummary` (`isOwnChannel`), `FeedGroupChannel` (`isOwnChannel`), `BridgeRemoteBlockPreview` (`arenaAuthorId`), `BridgeRemoteChannelPreview` (`ownerArenaUserId`), `ProfileResponse` (`collectedBlocks`, `counts.collectedBlocks`), `SyncStatusResponse` (`followedChannels`, `stats.ownedSyncedBlocks`, `stats.externalSyncedBlocks`, `stats.followedNetworkChannels`), `PruneSkipReason` (`"not_authored_by_user"`), `QuotaSummaryResponse` (`externalSyncedBlockCount`), `DiscoveryFeedResponse` (`scope`).
    - `src/lib/auth-policy.ts` & `src/lib/auth.ts` — Added strict `canMutateOwnedResource`, `computeBlockOwnershipAndCapabilities`, and updated `canConnectToChannel` to reject mutations on external mirrored Are.na channels (`arenaChannelId` owned by another user) while keeping `canEditOwnedResource` intact for backwards compatibility.
  - **Sync Engine, Bridge & Idempotent Ownership Repair**:
    - `src/lib/arena-bridge-core.ts` & `src/lib/sync-engine.ts` — Preserved real remote Are.na authors and channel owners (`upsertRemoteAuthor`), forced `pull_mirror` on external channels, added followed network channel pulling (`client.users.following`, capped at 6 recently updated channels) and network discovery feed caching (`me.feed`, excluding viewer's own actions), and ran automatic ownership repair after pull sync.
    - `src/lib/ownership-repair.ts` (**NEW**, worker-safe) & `src/app/api/sync/repair-ownership/route.ts` (**NEW**) — Idempotent `repairSyncedOwnershipForUser` / `repairSyncedOwnership` routine and authenticated same-origin `POST /api/sync/repair-ownership` endpoint re-parenting already-misattributed external channels & blocks to dedicated remote user records.
    - `src/lib/demo-store.ts` & `src/lib/demo-arena-sync.ts` — Added `remoteUsers`, `upsertDemoRemoteUser`, `repairDemoSyncedOwnership` (auto-run on store load), separated `channels` vs `followedChannels`, separated Profile `blocks` vs `collectedBlocks`, added `scope` filtering to `getDemoDiscoveryFeed`, and pulled followed network channels under remote owners.
  - **Quota & Auto-Pruner Isolation**:
    - `src/lib/quota-pruner.ts` & `src/app/api/sync/quota/route.ts` — Counted strictly distinct authored blocks (`blocks.authorId = userId`) toward online quota, enforced `not_authored_by_user` in `evaluatePruneSafetyGate` and `executeAutoPrunePlan`, and exposed `externalSyncedBlockCount` separately.
  - **Server-Side Route Enforcement & Separation**:
    - `src/app/api/blocks/[id]/route.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/connections/route.ts`, `src/app/api/channels/route.ts`, `src/app/api/feed/route.ts`, `src/app/api/users/[username]/route.ts`, `src/app/api/sync/status/route.ts`, `src/app/api/feed/discovery/route.ts`, `src/app/api/feed/discovery/load-more/route.ts`, `src/lib/feed-grouping.ts` — Enforced `403` on external block/channel edits/deletes and connections targeting external channels; separated Profile `blocks` vs `collectedBlocks`; defaulted Explore discovery to `scope=network` with `scope=all` toggle support; attached `isOwnChannel` and capability flags.
  - **UI Updates**:
    - `src/components/ProfileWorkspace.tsx` — Added separate top-level **`Channels`**, **`My Blocks`**, and **`Collected`** tabs alongside `Following`.
    - `src/components/DiscoveryFeedPanel.tsx` — Defaulted Explore to network-only (`scope=network`) with an inline **"Include my blocks"** toggle in desktop/mobile controls and empty state, and filtered connect targets to user-owned channels.
    - `src/components/HomeWorkspace.tsx` — Separated Feed source filter into **`All`** · **`Network (Other Users)`** · **`My Activity`**, excluding viewer's own Are.na actions from Network and external mirrored channels from My Activity.
    - `src/components/SyncSettingsWorkspace.tsx` — Added **"Repair attribution"** button, renamed primary table to **"My Synced Channels"**, added separate read-only **"Followed Network Channels"** table, and clarified owned vs excluded external block counts in the quota meter.
    - `src/components/BlockLightbox.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/ChannelTableView.tsx`, `src/components/ConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx` — Gated Edit/Delete/Shield/Push/AddBlock/Reorder/Pin/Disconnect controls on server capability & ownership flags, linked block authors to `/[username]`, rendered quiet read-only attribution on external Are.na items, and filtered connect popovers to user-owned channels.
  - **Tests**: Added `src/lib/pass18.test.ts` (5 unit & route tests covering remote attribution, idempotent repair, quota/pruner exclusion, `403` mutation guards, and Explore/Profile separation); updated `src/lib/demo-fallback.test.ts` to pass `scope: "all"` when asserting combined local + cache discovery.

- **Pass 19 (Unified Are.na Hub, Enumerated URL Navigation & Instant 0ms Block Lightbox)**:
  - **Unified Are.na Hub (`/bridge`) & Legacy Sync Removal**:
    - `src/components/ArenaHubWorkspace.tsx` (**NEW**) & `src/app/bridge/page.tsx` — Unified `/bridge` into a 3-tab hub (`?tab=browse|sync|storage`, defaulting to `browse`, auto-selecting `browse` on `?q=`, redirecting `#discovery-cache` to `/bridge?tab=storage#discovery-cache`) with an unboxed single-row status strip + primary `Sync Now`, Browse & Mirror inspector (`?q=...&page=N`) + collapsible active/failed jobs drawer, Sync & Accounts (inline PAT, My Synced Channels, Followed Network Channels with Pause/Resume & Remove mirror, Repair attribution, conditional Conflicts, Archived Vault, compact 5-row Recent Sync Runs), and Quota & Cache (authored-only Auto-Pruner + Dry-Run modal + embedded `DiscoveryCacheSettingsPanel`).
    - `src/components/DiscoveryCacheSettingsPanel.tsx` — Added `embedded?: boolean` prop for seamless Quota & Cache embedding.
    - `src/app/settings/sync/page.tsx` — Replaced legacy workspace with a server-side `redirect("/bridge?tab=sync")` (`HTTP 307`).
    - `src/components/SettingsWorkspace.tsx` — Removed legacy `"sync"` tab (`SettingsTab = "appearance" | "profile"`), synced tabs to `?tab=appearance|profile`.
    - `src/components/TopBar.tsx` — Removed `/settings/sync` menu item, labeled `/bridge` as `Are.na` and `/settings` as `Settings`, and passed clicked blocks as `seedBlock` into `openBlockModal`.
    - Updated all `/settings/sync` links across `ArenaConnectModal.tsx`, `ChannelHeader.tsx`, `DiscoveryFeedPanel.tsx`, `NotificationsWorkspace.tsx`, `SetupWorkspace.tsx`, `BlockCard.tsx`, and `src/app/api/arena/notifications/route.ts`.
    - Deleted obsolete `src/components/BridgeWorkspace.tsx` and `src/components/SyncSettingsWorkspace.tsx`.
  - **Followed-Channel Mirror Controls & Canonical Block Permalinks**:
    - `src/app/api/sync/followed/[id]/route.ts` (**NEW**) — Authenticated same-origin `PATCH` (`{ paused: boolean }` toggling `bridgeSyncMode` between `"none"` and `"pull_mirror"`) and `DELETE` (dropping mirrored channel + orphan external `arena_bridged` blocks while preserving every block collected into the user's own channels; enforces `403` on own/non-mirrored channels).
    - `src/app/api/blocks/[id]/route.ts` — Extended `GET` to resolve canonical `arena-<digits>` permalinks (local mirrored block -> `discoveryItems` -> live read-only `inspectArenaTarget` fallback).
    - `src/lib/demo-store.ts` — Added `updateDemoFollowedChannelMirror`, `removeDemoFollowedChannelMirror`, and `arena-<id>` resolution in `getDemoBlockDetail`.
  - **Instant (0ms) Block Lightbox & Client Preview Cache**:
    - `src/lib/block-cache.ts` (**NEW**) — Bounded `detailCache` + `previewCache`, `seedBlockPreviews`, `resolveInstantBlockDetail`, `fetchAndCacheBlockDetail`, and `invalidateCachedBlockDetail`.
    - `src/components/LightboxNavProvider.tsx` — Synchronous 0ms modal mount via `modalSession: { blockId, openedFromPath }` with `window.history.pushState`/`replaceState` + `popstate` URL sync (`/block/[id]`) and parallel `±1` neighbor prefetching.
    - `src/components/BlockLightbox.tsx` — Instant frame-1 render from `resolveInstantBlockDetail` with background hydration, removed redundant `/api/bridge/inspect` call on open, and added structured `Block ID` metadata row with one-click **Copy link**.
  - **Page-Enumerated URL Navigation (`?page=N`)**:
    - `src/lib/pagination.ts` (**NEW**) & `src/components/PaginationBar.tsx` (**NEW**) — Deterministic pagination utilities (`DEFAULT_GRID_PAGE_SIZE = 24`, `parsePageParam`, `paginateItems`, `buildPageRange`, `buildUrlWithParams`, `buildCanonicalBlockId`, `parseArenaBlockPermalinkId`) and monochrome `← Prev 1 2 3 … Next →` bar with `Copy page link`.
    - Wired URL-synced `?page=N`, tabs/filters, `seedBlockPreviews`, and canonical `/block/[id]` / `/block/arena-[id]` links across `HomeWorkspace.tsx`, `DiscoveryFeedPanel.tsx`, `ChannelWorkspace.tsx`, `ProfileWorkspace.tsx` (`src/app/[username]/page.tsx`), `SearchWorkspace.tsx`, `GroupsWorkspace.tsx` (`src/app/groups/page.tsx`), `GroupDetailWorkspace.tsx` (`src/app/groups/[slug]/page.tsx`), and `FollowingWorkspace.tsx` (`src/app/[username]/following/page.tsx`).
  - **Tests**: Added `src/lib/pass19.test.ts` (10 unit & route tests covering pagination helpers, canonical block IDs, instant preview/detail cache, followed-channel pause/resume & remove preserving collected blocks, route auth/origin/permalink guards, and zero stale `/settings/sync` UI links).

---

## 2. Verified Routes & Exports

- **Pages (live-checked in preview)**:
  - HTTP `200`: `/`, `/?mode=explore`, `/?mode=discovery`, `/[username]` (`/local`), `/[username]/[slug]` (`/local/brutalist-archival-grids`), `/block/[id]` (plus `/block/arena-[id]` and intercepting modal `@modal/(.)block/[id]`), `/bridge`, `/bridge?tab=sync`, `/bridge?tab=storage`, `/search`, `/groups`, `/groups/[slug]`, `/notifications`, `/setup`, `/settings`, `/tokens`
  - HTTP `307` redirect: `/settings/sync` -> `/bridge?tab=sync`
- **APIs**:
  - Core (live-checked HTTP 200 in demo preview): `/api/health`, `/api/auth/me`, `/api/feed`, `/api/feed/discovery`, `/api/sync/status`, `/api/sync/quota`, `/api/profile`, `/api/users/[username]`, `/api/channels`, `/api/channels/[slug]`, `/api/blocks`, `/api/blocks/[id]` (including `arena-<id>`), `/api/connections`, `/api/comments`, `/api/media/[...key]`, `/api/search`, `/api/export/[slug]`
  - Auth & Preferences: `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`, `/api/auth/arena/pat`, `/api/auth/arena`, `/api/auth/arena/start`, `/api/auth/arena/callback`, `/api/auth/preferences`
  - Are.na Bridge, Mirror & Rate Limits: `/api/bridge/inspect`, `/api/bridge/connect`, `/api/bridge/sync`, `/api/bridge/push`, `/api/bridge/ratelimit`, `/api/arena/feed`, `/api/arena/following`, `/api/arena/groups`, `/api/arena/notifications`
  - Discovery & Sync/Pruner: `/api/feed/discovery/load-more`, `/api/discovery/connect`, `/api/discovery/cache`, `/api/discovery/cache/clear`, `/api/sync/trigger`, `/api/sync/status`, `/api/sync/resolve`, `/api/sync/quota`, `/api/sync/repair-ownership`, `/api/sync/followed/[id]` (`PATCH`/`DELETE`), `/api/sync/prune/dry-run`, `/api/sync/prune/run`, `/api/sync/restore/[connectionId]`

---

## 3. Exact Verification Outputs (Pass 19)

- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **115 pass, 0 fail** across 14 files in `857ms` (including all 10 new Pass 19 tests in `src/lib/pass19.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `node scripts/run-next-build.mjs`)**: `Build succeeded - the applet is compiled`.
- **Live Preview Route Smoke Check (`http://127.0.0.1:3000`)**:
  - `GET /settings/sync`: HTTP `307` -> `Location: /bridge?tab=sync`.
  - `GET /bridge`, `/bridge?tab=sync`, `/bridge?tab=storage`, `/settings`, `/`, `/?mode=discovery`, `/local`, `/groups`: all HTTP `200`.

---

## 4. Host-Only Next Steps (Jellyserve Fresh Install & GitHub Updates)

1. **First-Time Install on `media-server` (Administrator PowerShell)**:
   ```powershell
   git clone https://github.com/GeneYuus/loc.al.git "D:\Jellyserve\loc.al\src"
   powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\loc.al\src\docker\install-jellyserve.ps1"
   ```
   - Creates `D:\Jellyserve\loc.al\{src,postgres,redis,media}`, injects `loc-al-db`, `loc-al-redis`, and `loc-al` into `D:\Jellyserve\docker-compose.yml` (with backup & rollback), auto-generates missing secrets in `D:\Jellyserve\.env`, adds Windows Firewall rule `"loc.al 3080"`, and verifies Tugtainer protection labels & `/api/health`.
2. **Pulling New GitHub Revisions Later**:
   - **Local git pull + rebuild (default)**:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\loc.al\src\docker\update-jellyserve.ps1"
     ```
   - **Optional GHCR prebuilt image pull**: Set `LOC_AL_IMAGE=ghcr.io/geneyuus/loc.al:latest` in `D:\Jellyserve\.env`, then run:
     ```powershell
     powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\loc.al\src\docker\update-jellyserve.ps1" -PullImage
     ```
3. **Web Clipper Extension**: Load `D:\Jellyserve\loc.al\src\extension` (Chrome/Edge) or `D:\Jellyserve\loc.al\src\extension\manifest.json` (Waterfox/Firefox), set Server URL to `http://100.78.162.22:3080`, and paste `LOCAL_API_KEY` from `D:\Jellyserve\.env`.

---

## 5. Pass 20–21 Update — Continuous Autopilot, Zero Double-Sync, Pure Are.na Nav, Dedicated Offline View, Liquid Glass Motion & Per-Account Splash Toggle

### Summary of Changes
1. **Continuous Are.na Autopilot & Zero Double-Sync**:
   - Added choosable sync/prune interval presets (`Off, 5m, 15m, 30m, 1h, 6h, 24h`), archive-first online auto-pruning, and opt-in auto-upload of newly created local channels (`src/lib/autopilot.ts`, `src/worker/index.ts`, `src/lib/sync-engine.ts`, `src/lib/arena-bridge-core.ts`, `src/app/api/auth/preferences/route.ts`).
   - Added single-flight sync locks, unchanged-channel skip detection, and cache-first Hub inspect with explicit Refresh to eliminate duplicate Are.na sync runs (`src/lib/autopilot.test.ts`, `src/lib/sync-dedupe.test.ts`).
2. **Pure Are.na Hybrid Navigation & Dedicated `/offline` View**:
   - Removed the redundant top-level `Channels` tab from the Home breadcrumb (`loc.al / Feed · Explore · Profile`; legacy `?view=channels` / `?tab=channels` routes map cleanly to `Explore -> Channels`).
   - Removed the left hamburger sidebar completely so desktop & mobile navigation stays strictly Are.na-style (`src/components/TopBar.tsx`, `src/components/VaultOverlayProvider.tsx`).
   - Added direct `Sync Bridge` (`/bridge?tab=sync`) and `Offline` (`/offline`) links in the header, plus `Splash Screen`, `Sync Bridge`, `Offline View`, and `Pruned Files` (with live count) in the Profile Menu and Offline View header.
   - Built dedicated zero-API `/offline` local replication workspace (`src/app/offline/page.tsx`, `src/components/OfflineVaultWorkspace.tsx`) with `All`, `Channels`, `Blocks`, and `Pruned Files` tabs plus one-click Restore to Are.na.
3. **Crisp Apple Liquid Glass & Snappy iOS Spring Motion (`motion`)**:
   - Added `motion` (`motion/react`), root `MotionShell` (`<MotionConfig reducedMotion="user">`), theme-aware Liquid Glass surfaces across all 4 `@aredotna/tokens` palettes (`src/app/globals.css`), and snappy iOS spring presets (`src/lib/motion.ts`) across the splash screen, popovers, modals, tabs, and `BlockLightbox` directional `←`/`→` slides.
4. **Per-Account Home Splash Screen Toggle (`showLandingSplash`, default `true`)**:
   - Added `show_landing_splash` column (`default true`) in `src/db/schema.ts` and idempotent migration in `src/db/migrate.ts`, wired through `src/lib/types.ts`, `src/lib/auth.ts`, `src/app/api/auth/login/route.ts`, `src/app/api/auth/preferences/route.ts`, `src/components/AuthProvider.tsx`, and `src/lib/demo-store.ts`.
   - Placed the iOS spring toggle both inside the Liquid Glass splash screen footer (`src/components/VaultOverlayProvider.tsx`) and in Account Settings -> Appearance (`src/components/SettingsWorkspace.tsx`), with automatic browser `localStorage` fallback for unauthenticated guests.

### Verified Routes & Exports
- **New/Updated Pages**: `/offline`, `/offline?view=channels`, `/offline?view=blocks`, `/offline?view=pruned`, `/bridge?tab=sync`, `/settings`, `/`
- **Updated API**: `GET`/`PATCH /api/auth/preferences` (strict boolean validation on `showLandingSplash`, same-origin check, server-side session enforcement)
- **New Helpers**: `src/lib/motion.ts`, `src/lib/vault-navigation.ts` (`shouldAutoOpenLandingSplash`, `normalizeOfflineView`, `resolveHomeNavigationFromQuery`, `summarizeSyncBridgeStatus`)

### Exact Verification Outputs (Pass 21)
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **136 pass, 0 fail** across 18 files in `1.88s` (including `vault-navigation.test.ts`, `autopilot.test.ts`, and `sync-dedupe.test.ts`).
- **Production Build (`compile_applet`)**: `Build succeeded - the applet is compiled`.
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Unresolved Items**: None.

---

## 6. Pass 22 Update — CI/CD Docker ABI Parity, Node.js 24 Actions, Worker Decoupling & Jellyserve PowerShell Hardening

### Summary of Changes
1. **Docker Buildx glibc ABI Parity & Deterministic `esbuild` (`docker/Dockerfile`, `package.json`, `package-lock.json`)**:
   - Switched `docker/Dockerfile` base image from `node:22-alpine` (musl) to `node:22-bookworm-slim` (glibc) so `npm ci` matches `package-lock.json` native prebuilds (`@next/swc`, `@tailwindcss/oxide`, `lightningcss`, `sharp`/`libvips`) 1:1.
   - Replaced `apk` with `apt-get install -y --no-install-recommends ca-certificates curl libvips42`, switched non-root user creation to `groupadd`/`useradd` (`nextjs`, UID/GID `1001`), updated `HEALTHCHECK` (and Compose snippet / installer healthchecks) to `curl -fsS http://127.0.0.1:3080/api/health >/dev/null || exit 1`, and separated Stage 3 `RUN` layers (`npm run build`, `migrate.cjs`, `worker.cjs`) for immediate BuildKit failure isolation.
   - Explicitly pinned `esbuild` (`0.25.12`) in `package.json` `devDependencies` and `package-lock.json` so `npx --no-install esbuild` never depends on transitive resolution.
2. **GitHub Actions Node.js 24-Native Upgrade (`.github/workflows/docker-publish.yml`)**:
   - Upgraded all five actions to Node.js 24-native majors: `actions/checkout@v6`, `docker/setup-buildx-action@v4`, `docker/login-action@v4`, `docker/metadata-action@v6`, and `docker/build-push-action@v7`, while preserving `permissions`, `platforms: linux/amd64`, `NODE_BUILD_HEAP_MB=4096`, and GHA BuildKit caching.
3. **Zero-`next/*` Worker & Migration Graph + `motion` Optimization**:
   - Added framework-free `src/lib/db-bootstrap.ts` (`ensureDbAndOwner`, `slugifyTitle`, `isValidUuid`), re-exported from `src/lib/api-helpers.ts`, and moved `DEFAULT_USER_PREFERENCES` into framework-free `src/lib/auth-policy.ts` (re-exported from `src/lib/auth.ts`).
   - Updated `src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`, `src/lib/ownership-repair.ts`, `src/lib/demo-store.ts`, and `src/lib/auth.ts` so both `src/worker/index.ts` and `src/db/migrate.ts` have **zero** transitive imports of `next/*` or `server-only`.
   - Restored `'motion'` in `next.config.ts` `experimental.optimizePackageImports` (`['@aredotna/icons', 'lucide-react', 'motion']`).
4. **Windows PowerShell 5.1 ASCII Fix & Jellyserve Invariants (`docker/install-jellyserve.ps1`, `docker/docker-compose.snippet.yml`)**:
   - Replaced all 8 BOM-less UTF-8 em-dashes (`—`) in `docker/install-jellyserve.ps1` with pure ASCII `-` (zero bytes `> 0x7F` across both `install-jellyserve.ps1` and `update-jellyserve.ps1`).
   - Added optional `-UseNamedPostgresVolume` switch (`loc_al_postgres:/var/lib/postgresql/data` + idempotent top-level `volumes:` declaration) as a clean 1-flag fallback for Docker Desktop WSL2 NTFS permission issues.
   - Preserved all Jellyserve target invariants (`media-server`, `100.78.162.22`, forward-slash mounts, `dev.quenary.tugtainer.protected: "true"` on all 3 services, port `0.0.0.0:3080:3080`, `MINIFLUX_URL`, `TZ=America/New_York`, and admin-gated `"loc.al 3080"` firewall rule).
5. **Regression Tests (`src/lib/pass22.test.ts`)**:
   - Added 6 `node:test` invariant checks covering transitive worker/migration imports, `db-bootstrap` exports, pure-ASCII PowerShell byte validation, Node 24 workflow action majors, Bookworm Slim Dockerfile + `esbuild` pin + `motion` optimization, and Jellyserve Compose snippet invariants.

### Exact Verification Outputs (Pass 22)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **142 pass, 0 fail** across 19 files in `1096.00ms` (including all 6 new tests in `src/lib/pass22.test.ts`).
- **Standalone Runtime Bundles (`npx --no-install esbuild`)**: `migrate.cjs` (`40.7kb`, `10ms`) and `worker.cjs` (`335.0kb`, `48ms`) compiled cleanly with zero `next/*` or `server-only` `require()` calls.
- **ESLint (`npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`npm run build` / `node scripts/run-next-build.mjs`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 7. Pass 23 Update — Security Hardening: CSRF Origin Enforcement, Global HTTP Headers, Private Media Isolation & Auth Rate Limiting

### Summary of Changes
1. **Cookie-Mutation Origin Enforcement & Strict Sync Ownership**:
   - Enforced `isAllowedCookieOrigin(request)` (HTTP `403 { error: "Cross-origin cookie mutation blocked." }`) on `src/app/api/sync/trigger/route.ts` and `src/app/api/sync/resolve/route.ts` so 100% of `POST`/`PATCH`/`PUT`/`DELETE` routes under `src/app/api/` enforce either `requireWriteActor` or `isAllowedCookieOrigin`.
   - Replaced `canEditOwnedResource` with strict `canMutateOwnedResource` in `src/app/api/sync/resolve/route.ts` so admins cannot mutate external mirrored Are.na items.
   - Hardened `isAllowedCookieOrigin` (`src/lib/auth-policy.ts`) and `collectAllowedHosts` (`src/lib/local-api-auth.ts`) to fail closed when `Origin`, `Sec-Fetch-Site`, and `Referer` are all omitted, and to ignore client-supplied `X-Forwarded-Host` unless `TRUST_PROXY_HEADERS=true` or matching `APP_URL`/`BASE_URL`.
2. **Fail-Closed API Key Verification & Container Secret Hygiene**:
   - Updated `verifyLocalApiKey` (`src/lib/local-api-auth.ts`) to always return `false` for empty/whitespace configured keys and to reject `change_me_` placeholder values when `NODE_ENV === "production"`.
   - Added non-fatal startup security warning checks in `docker/entrypoint.sh` when `SESSION_ENCRYPTION_KEY` is unset or when `LOC_AL_DB_PASSWORD` / `LOCAL_API_KEY` still contain `change_me_` placeholders, and documented `TRUST_PROXY_HEADERS` and `ALLOW_IFRAME_EMBED` in `.env.example`.
3. **Global HTTP Security Headers (`next.config.ts`)**:
   - Added `async headers()` on `/(.*)` emitting `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `X-DNS-Prefetch-Control: off`, and `Content-Security-Policy` (including `frame-ancestors 'self'` in Docker production builds unless `ALLOW_IFRAME_EMBED=true`, while keeping AI Studio preview iframes, `THEME_INIT_SCRIPT`, `data:`/`blob:` previews, and Are.na CDN images working).
4. **Private-Channel Media Isolation & Sandbox Headers (`src/lib/media-access.ts`, `src/app/api/media/[...key]/route.ts`)**:
   - In production (non-demo) mode, queries blocks linked to the requested `local_file_path` or `thumb_file_path`; files referenced exclusively by `private` channel(s) return `404` for unauthenticated or non-owner callers and emit `Cache-Control: private, max-age=31536000, immutable` for authorized channel owners/block authors.
   - Added `Content-Disposition: inline` across media responses and `Content-Security-Policy: default-src 'none'; sandbox` for `.html`/`.htm` alongside existing `.svg` sandboxing.
5. **Sliding-Window Auth Rate Limiter (`src/lib/auth-ratelimit.ts`, `/api/auth/login`, `/api/auth/register`)**:
   - Added a bounded in-memory sliding-window limiter with optional Redis backing and graceful memory fallback: max `10` failed logins per `(ip, username)` per `15` minutes (cleared immediately on successful login) and max `5` registration attempts per `ip` per `15` minutes, returning HTTP `429` with `Retry-After`.
6. **Tests (`src/lib/pass23.test.ts`, `src/lib/autopilot.test.ts`)**:
   - Added 8 new tests in `src/lib/pass23.test.ts` verifying cross-origin/headerless `403` blocking on sync routes, 100% mutation route audit, `isAllowedCookieOrigin` fail-closed & spoofed proxy-host defense, fail-closed `verifyLocalApiKey`, sliding-window `429` + `Retry-After` + reset on login/register, private-channel media isolation + sandbox headers, and global headers/startup warnings.
   - Updated synthetic browser `PATCH` requests in `src/lib/autopilot.test.ts` to include a same-origin `Origin` header.

### Exact Verification Outputs (Pass 23)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **150 pass, 0 fail** across 20 files in `1198.00ms` (including all 8 new tests in `src/lib/pass23.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`npm run build` / `node scripts/run-next-build.mjs`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 8. Pass 24 Update — Pulled-Media Non-Ownership, Zero Quota Impact, Local Mirror Disk Reclamation & Apple iOS Liquid Glass + Adaptive GPU Motion Polish

### Summary of Changes
1. **Fail-Closed Pulled-Media External Ownership & Zero Block-Quota Impact**:
   - Exported fail-closed `isRemoteIdentityLocalOwner` and `ensureExternalArenaPlaceholderUser` (`@arena-external`, `isLocalOwner = false`) in `src/lib/arena-bridge-core.ts`, and hardened `upsertArenaUser`, `mirrorAndUpsertArenaBlock`, `syncArenaChannel`, `src/lib/sync-engine.ts`, `src/lib/ownership-repair.ts`, `src/lib/quota-pruner.ts`, `src/lib/demo-store.ts`, and `src/app/api/bridge/sync/route.ts`.
   - Pulling a mirror or mirroring remote Are.na channels/blocks never falls back to assigning ownership to the signed-in local user—even when remote author/owner metadata is missing or `myArenaUserId` is unset. External blocks/channels stay strictly read-only (`ownership: "external_arena"`, `canEdit: false`, `canDelete: false`, `bridgeSyncMode: "pull_mirror"`).
   - Pulled external media and external mirrored channels contribute **0** blocks to the user's online block quota (`ownedSyncedBlocks` / `activeOnlineLocalCount`) and auto-prune eligibility (`evaluatePruneSafetyGate` rejects external `channelOwnerId` with `not_authored_by_user`), including when collected into the user's own channels.
2. **Local-Only External Mirror Removal & Disk Media Reclamation**:
   - Added path-confined, reference-counted `reclaimUnreferencedMediaFiles` in `src/lib/storage.ts`.
   - Upgraded `DELETE /api/sync/followed/[id]` (PostgreSQL + Demo Mode) to remove the local external channel mirror and orphan external blocks, unlink only unreferenced `/data/media` files, preserve any blocks collected into the user's own channels (and their disk media), and return `removedMediaFiles` + `freedBytes`—with **zero** Are.na remote delete calls (`DELETE /api/channels/[slug]` remains strictly `403` for external mirrors).
   - Surfaced local-only `"Remove local mirror"` actions with inline confirmation and freed-disk reporting in `ChannelHeader.tsx`, `ProfileWorkspace.tsx`, and `ArenaHubWorkspace.tsx`.
3. **4-Theme Apple iOS Liquid Frosted Glass Optical Polish (`src/app/globals.css`)**:
   - Tuned `--arena-glass-bg`, `--arena-glass-bar-bg`, `--arena-glass-well`, `--arena-glass-sheen`, `--arena-scrim`, top specular catchlights, and soft bottom rims across all 4 themes (`light`, `dark`, `dawn`, `dusk`).
   - Added `.arena-liquid-glass-bar`, `.arena-liquid-glass-well`, `.arena-scrim`, and `@media (prefers-reduced-transparency: reduce)` opaque fallbacks while keeping archival content canvases untouched.
4. **Adaptive Native-Refresh-Rate GPU Motion, Modal Accessibility & Semantic Z-Index Ladder**:
   - Wrapped root motion in `<LazyMotion features={domAnimation}><MotionConfig reducedMotion="user">` (`src/components/MotionShell.tsx`), added `glassPopoverUpVariants` (`src/lib/motion.ts`), and kept all spring animations display-refresh-rate-adaptive via GPU compositor properties (`transform`, `opacity`) with no hardcoded 60fps throttling.
   - Replaced `layout` projection on switch thumbs (`VaultOverlayProvider.tsx`, `SettingsWorkspace.tsx`) with compositor-only `x` transforms, eliminated stacked full-viewport `backdrop-filter` in `BlockLightbox.tsx` and `VaultOverlayProvider.tsx` (using tint-only `.arena-scrim`), and switched `AddBlockModal.tsx` to `sheetBottomVariants` on mobile (`<= 520px`).
   - Added shared `src/hooks/use-modal-accessibility.ts` (reference-counted scroll lock with scrollbar compensation, Tab focus trap, top-of-stack Escape close, focus restore) and unified all modals/overlays (`TopBar`, `AddBlockModal`, `NewChannelModal`, `ArenaConnectModal`, `ProfileSettingsModal`, `GuestAuthPromptModal`, `ArenaHubWorkspace` Dry-Run modal, `BlockLightbox`, `PresentationMode`, `VaultOverlayProvider`, `BridgeConnectPopover`) onto `.arena-liquid-glass*` and the semantic z-index ladder (`z-[30]` -> `z-[40]` -> `z-[50]` -> `z-[60]` -> `z-[70]` -> `z-[80]`).
   - Gated home splash auto-open to at most once per browser session (`SESSION_SPLASH_SEEN_KEY = "loc-al-splash-seen"`).
5. **Tests (`src/lib/pass24.test.ts`)**:
   - Added 10 `node:test` tests covering fail-closed remote identity matching, external channel quota/prune isolation, end-to-end external pull-mirror attribution & disk reclamation (preserving collected files), path-traversal safety, Liquid Glass 4-theme tokens, adaptive GPU motion, modal accessibility, z-index hierarchy, and per-session splash gating.

### Exact Verification Outputs (Pass 24)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **160 pass, 0 fail** across 21 files in `1076.00ms` (including all 10 new tests in `src/lib/pass24.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`npm run build` / `node scripts/run-next-build.mjs`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 9. Pass 25 Update — Instant Navigation: Persistent TopBar Shell, SWR Route Cache, Lazy Grid Decoding & DB Indexes

### Summary of Changes
1. **Persistent Root `<TopBar />` Chrome (`src/components/AppChrome.tsx`, `src/app/layout.tsx`, `src/components/TopBar.tsx`, `src/components/AddBlockModal.tsx`)**:
   - Created `src/components/AppChrome.tsx` mounted once inside `src/app/layout.tsx` (inside `AuthProvider` -> `VaultOverlayProvider` -> `LightboxNavProvider`, above `{children}` and `{modal}`), exposing lightweight page hooks (`useChromeChannelContext`, `useChromeChannelCreated`, `useChromeSearchBinding`).
   - Removed duplicate `<TopBar />` mounts across all workspace components (`HomeWorkspace`, `ChannelWorkspace`, `ProfileWorkspace`, `OfflineVaultWorkspace`, `ArenaHubWorkspace`, `SearchWorkspace`, `GroupsWorkspace`, `GroupDetailWorkspace`, `FollowingWorkspace`, `NotificationsWorkspace`, `SettingsWorkspace`, `SetupWorkspace`, `LoginWorkspace`, and `src/app/block/[id]/page.tsx`).
   - Added a **60-second** user-ID-keyed module TTL cache (`unreadCountCache`) for notification unread counts in `TopBar.tsx` so route clicks do not re-hit `/api/arena/notifications`.
   - Updated `VaultOverlayProvider.tsx` to defer its 3 summary fetches (`/api/sync/status`, `/api/channels`, `/api/blocks?limit=1`) strictly until the splash overlay opens, backed by a **30-second** TTL cache with single-flight deduplication.
2. **Client Stale-While-Revalidate Route Cache (`src/lib/route-cache.ts`)**:
   - Built a bounded in-memory LRU SWR cache (`maxEntries = 64`, `staleMs = 30_000`, `maxAgeMs = 300_000`) with single-flight request deduplication (`fetchRouteSWR`, `prefetchRoute`), prefix invalidation (`invalidateRouteCache`), and `80ms` debounced pointer/focus prefetch helpers (`scheduleRoutePrefetch`, `cancelScheduledRoutePrefetch`, `createRoutePrefetchHandlers`).
   - Wired `route-cache.ts` into `HomeWorkspace.tsx`, `ChannelWorkspace.tsx`, `ProfileWorkspace.tsx`, `OfflineVaultWorkspace.tsx`, and `ArenaHubWorkspace.tsx`, invalidating relevant API prefixes immediately after mutations.
   - Added `80ms` debounced `onPointerEnter`/`onFocus` prefetching on channel cards and profile links across `HomeWorkspace`, `ProfileWorkspace`, `OfflineVaultWorkspace`, and `DiscoveryFeedPanel`.
3. **Lazy Async Image Decoding, `content-visibility: auto`, Memoized Cards & Dynamic Modal Splitting**:
   - Added `loading="lazy" decoding="async"` across grid images in `BlockCard.tsx`, `OfflineVaultWorkspace.tsx`, `HomeWorkspace.tsx`, `DiscoveryFeedPanel.tsx`, `ProfileWorkspace.tsx`, and `ArenaHubWorkspace.tsx`, with `priority` above-the-fold support (`loading="eager" fetchPriority="high"`) for the first 4 tiles.
   - Wrapped `BlockCard` in `React.memo` and added `content-visibility: auto; contain-intrinsic-size: 315px 350px;` on `.arena-block-cell` plus `contain: layout style;` on `.arena-block-grid` / `.arena-block-grid-compact` in `src/app/globals.css`.
   - Dynamically imported heavy overlays and panels via `next/dynamic({ ssr: false })`: `AddBlockModal`, `NewChannelModal`, `ArenaConnectModal`, `PresentationMode`, and `DiscoveryCacheSettingsPanel`.
4. **PostgreSQL Sort & Private Media Lookup Indexes (`src/db/schema.ts`, `src/db/migrate.ts`)**:
   - Added idempotent B-tree indexes (`CREATE INDEX IF NOT EXISTS`): `channels_owner_updated_idx` on `channels (owner_id, updated_at)`, `blocks_updated_at_idx` on `blocks (updated_at)`, `blocks_local_file_path_idx` on `blocks (local_file_path)`, and `blocks_thumb_file_path_idx` on `blocks (thumb_file_path)`.
5. **Tests (`src/lib/pass25.test.ts`)**:
   - Added 9 `node:test` tests verifying SWR fresh hits, stale background revalidation (`onUpdate`), single-flight coalescing, bounded LRU eviction/promotion, prefix invalidation, single root `<TopBar />` mounting across all workspaces, 60s/30s TTL caching + dynamic modal splitting, lazy/async grid decoding + `React.memo` + `content-visibility: auto`, and all 4 PostgreSQL indexes.

### Exact Verification Outputs (Pass 25)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **169 pass, 0 fail** across 22 files in `1079.00ms` (all 160 prior tests + 9 new tests in `src/lib/pass25.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: `0 errors, 0 warnings` (exit code `0`).
- **Production Build (`NODE_ENV=production npm run build` / `compile_applet`)**: `Compiled successfully in 39.8s`, `Generating static pages (24/24)` (exit code `0`).
- **Unresolved Items**: None.

---

## 10. Pass 26 Update — Are.na Timestamp Fidelity & Local Mirror Timestamp Separation

### Summary of Changes
1. **Pure Canonical Timestamp Helper (`src/lib/arena-timestamps.ts`)**:
   - Added worker-safe pure helpers (0 `next/*` or `server-only` imports): `parseArenaTimestamp`, `resolveCanonicalConnectionTime`, `resolveCanonicalBlockTimestamps`, `resolveCanonicalChannelTimestamps`, `SYNC_STAMP_REPAIR_WINDOW_MS` (2 minutes), and `isLikelySyncStampedTimestamp`.
   - Enforces strict precedence (`remoteConnectedAt` -> `remoteBlockCreatedAt` -> `remoteBlockUpdatedAt` -> `existingConnectedAt` -> `fallbackNow`) and preserves historical Are.na `created_at`/`updated_at` without ever stamping the local sync clock or clamping `updatedAt` upward.
2. **Schema, Idempotent Migration & Types (`src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/types.ts`)**:
   - Added `local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` (`localAddedAt`) to `channels`, `blocks`, and `connections` in `src/db/schema.ts` and idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements in `src/db/migrate.ts`.
   - Exposed optional `localAddedAt?: string | null` on `ChannelSummary`, `BlockSummary`, and `ConnectionWithBlock`, plus `createdAt`/`connectedAt` on `BridgeRemoteChannelPreview` and `BridgeRemoteBlockPreview`.
3. **PostgreSQL Bridge, Sync Engine & Automatic Pull Repair (`src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`, `src/lib/sync-dedupe.ts`, `src/worker/index.ts`)**:
   - Updated `normalizeRemoteChannel`, `normalizeRemoteBlock`, `mirrorAndUpsertArenaBlock`, `syncArenaChannel`, `pullSingleRemoteBlock`, and `runPullSync` to preserve authentic Are.na `created_at`, `updated_at`, and `connection.connected_at` separately from immutable `localAddedAt`.
   - Stopped pull completion from overwriting `channels.updatedAt` with sync `now`; kept `lastSyncedAt = max(now, remoteUpdatedMs)` so the bidirectional push gate (`updatedAt > lastSyncedAt`) never false-triggers after a pull while still firing on genuine local edits.
   - Added `needsTimestampRepair` to `isChannelSyncUpToDate`, `channelHasSyncStampedConnections(...)`, and idempotent `repairSyncedTimestamps()` so already-synced channels with sync-clock `connected_at` values automatically refresh canonical timestamps on the next normal pull without re-downloading local media.
4. **Demo Store, Demo Sync & API Payloads (`src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`, `src/app/api/{blocks/[id],channels/[slug],channels,feed}/route.ts`)**:
   - Preserved canonical Are.na timestamps separately from `localAddedAt` in Demo Mode, flagged `needsTimestampRepair` in `getDemoChannelSyncMap()`, exported `repairDemoSyncedTimestamps()`, and exposed `localAddedAt` across Postgres and Demo JSON responses.
5. **Quiet Lightbox Metadata Row (`src/components/BlockLightbox.tsx`)**:
   - Added a single quiet `Mirrored` row (`text-[0.72rem] text-arena-fg-muted/75`, `arena-mono-axis`, relative age with full-date `title`) strictly inside `BlockLightbox` metadata when `block.origin === "arena_bridged"` and `|localAddedAt - displayDate| > 5 minutes`. Feeds, grids, and channel tables remain untouched.
6. **Tests (`src/lib/pass26.test.ts`)**:
   - Added 7 `node:test` tests covering `parseArenaTimestamp`, `resolveCanonicalConnectionTime`, `resolveCanonicalBlockTimestamps`/`resolveCanonicalChannelTimestamps`, bidirectional push-gate safety, `isLikelySyncStampedTimestamp` + `isChannelSyncUpToDate({ needsTimestampRepair: true })`, Demo Mode canonical persistence & automatic sync-stamp repair without mutating `localAddedAt`, and schema/migration/Lightbox/worker-purity invariants.

### Exact Verification Outputs (Pass 26)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **176 pass, 0 fail** across 23 files in `2.76s` (all 169 prior tests + 7 new tests in `src/lib/pass26.test.ts`, including `pass22.test.ts` worker purity check).
- **ESLint (`npm run lint` / `eslint .`)**: `0 errors, 0 warnings` (exit code `0`).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 33.4s`, `Generating static pages (24/24)` (exit code `0`).
- **Unresolved Items**: None.

---

## 11. Pass 27 Update — Native Lagless iOS Liquid Frosted Glass Engine

### Summary of Changes
1. **Shared Lagless Optical Ticker (`src/lib/liquid-glass-engine.ts`)**:
   - Implemented a zero-dependency, SSR-safe client controller (`LiquidGlassTicker`, `dampStep`, `getLiquidGlassTicker`, `canRunInteractiveLiquidGlass`, `createNoopLiquidGlassController`).
   - Uses frame-rate-independent exponential damping (`alpha = 1 - Math.exp(-lambda * clampedDt)` with `dt <= 0.05s` clamping) for consistent physics across 60Hz–144Hz ProMotion displays.
   - Implements automatic calm-sleep hibernation (`cancelAnimationFrame` when all surfaces settle within `SETTLE_EPSILON = 0.001`), passive `scroll`/`wheel`/`touchmove` yield gating (`yieldOnTouchScroll` pausing updates for `120ms` during active scrolling), and a capability gate returning a no-op controller under SSR, `(hover: none)`, `prefers-reduced-motion: reduce`, or `prefers-reduced-transparency: reduce`.
2. **Reusable Native `<LiquidGlassSurface>` Component (`src/components/LiquidGlassSurface.tsx`)**:
   - Created a polymorphic glass primitive supporting `variant: "bar" | "popover" | "modal" | "pill"`, `as?: "div" | "aside" | "nav" | "header"`, optional `motion/react` entrance props, merged `ref` forwarding, and zero-rerender direct DOM custom-property updates (`--glass-spot-x` / `--glass-spot-y`).
   - Enables whisper-subtle interactive specular catchlight by default strictly on `modal` and `popover` surfaces on fine-pointer desktop, keeping `bar` and `pill` surfaces optically calm and static.
3. **4-Theme Optical Blend & Specular Calibration (`src/app/globals.css`)**:
   - Wired Are.na's exact `@aredotna/tokens` optical blend modes across all 4 themes (`light`/`dawn`: `--arena-blend: multiply`, `dark`/`dusk`: `--arena-blend: screen`).
   - Calibrated theme-specific `backdrop-filter` brightness (`light`/`dawn`: `blur(24px) saturate(190%) brightness(1.03)` on modals, `blur(20px) saturate(180%)` on bars; `dark`/`dusk`: `blur(24px) saturate(185%) brightness(0.94)` on modals, `blur(20px) saturate(175%)` on bars).
   - Added `.arena-glass-sheen-reactive::before` whisper-subtle radial specular catchlight gated strictly to `@media (hover: hover) and (pointer: fine)` on hover and explicitly disabled (`display: none`) under both `prefers-reduced-transparency: reduce` and `prefers-reduced-motion: reduce`, while preserving zero `backdrop-filter` on archival `.arena-block-cell` / grid surfaces.
4. **Full Elevated Chrome Adoption**:
   - Adopted `<LiquidGlassSurface>` across `TopBar.tsx` (desktop bar, mobile dock bar, desktop dropdown popovers, upward mobile dock sheets), `VaultOverlayProvider.tsx` (splash card), `BlockLightbox.tsx` (modal frame and actions popover), `AddBlockModal.tsx`, `NewChannelModal.tsx`, `ArenaConnectModal.tsx`, `ProfileSettingsModal.tsx`, `GuestAuthPromptModal.tsx`, `ConnectPopover.tsx`, `BridgeConnectPopover.tsx`, and `ArenaHubWorkspace.tsx` (dry-run modal), preserving all Pass 24 `useModalAccessibility` hooks, z-index layers (`z-[30]`–`z-[80]`), tint-only scrims, and directional springs.
5. **Tests (`src/lib/pass27.test.ts`)**:
   - Added 4 `node:test` suites verifying `dampStep` frame-rate independence (60Hz vs 120Hz/144Hz `< 1e-4`) and large-`dt` clamping, `LiquidGlassTicker` calm-sleep hibernation & `120ms` scroll-yield gating, 4-theme `--arena-blend` / calibrated filters / reduced-motion & reduced-transparency sheen disablement / zero grid blur, and `<LiquidGlassSurface>` adoption with zero DOM-capture or WebGL bloat.

### Exact Verification Outputs (Pass 27)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **180 pass, 0 fail** across 24 files in `2.39s` (all 176 prior tests + 4 new test suites in `src/lib/pass27.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: `0 errors, 0 warnings` (exit code `0`).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 34.2s`, `Generating static pages (24/24)` (exit code `0`).
- **Unresolved Items**: None.

---

## 12. Pass 28 Update — Are.na Archival Restraint: Zero UI Verbosity, Exact Token Rhythm & Quiet Keyboard Craft

### Summary of Changes
1. **Quiet Inline `?` Disclosure Popover (`src/components/QuietInfoPopover.tsx`)**:
   - Built a minimal Liquid Glass popover (`<LiquidGlassSurface variant="popover">`, `z-[50]`) triggered by a quiet inline `?` button with outside-click and `Escape` dismissal, `aria-expanded`, `aria-controls`, and `arena-mono-axis` rows.
   - Mounted strictly on **Twilight** (solar clock schedule `05:00 Dawn`, `09:00 Light`, `17:00 Dusk`, `21:00 Dark` in `SettingsWorkspace.tsx`) and **Auto-Prune** (4-check SHA-256 safety gate in `ArenaHubWorkspace.tsx`), keeping all other headings completely free of disclosure clutter.
2. **Quiet Global Keyboard Navigation (`src/lib/global-shortcuts.ts`, `src/hooks/use-global-shortcuts.ts`, `src/components/AppChrome.tsx`, `src/components/TopBar.tsx`)**:
   - Extracted framework-free shortcut helpers (`GLOBAL_CHORD_TIMEOUT_MS = 900`, `GLOBAL_CHORD_ROUTES`, `isEditableTarget`, `resolveGlobalChordRoute`, `hasOpenModalDialog`) into `src/lib/global-shortcuts.ts` and mounted `useGlobalShortcuts` once globally inside `AppChrome.tsx`.
   - Active quietly with zero UI hint clutter: `/` focuses TopBar search (removed duplicate listener in `TopBar.tsx`), `g+h` -> `/`, `g+e` -> `/?mode=explore`, `g+o` -> `/offline`, `g+b` -> `/bridge?tab=sync`, `g+s` -> `/settings`, and `n` -> opens `AddBlockModal` when signed in. Strictly ignored when focus is inside `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, or when `[role="dialog"][aria-modal="true"]` is open.
3. **Brutal Brevity & Data-First Archival Copy**:
   - **Home Splash (`src/components/VaultOverlayProvider.tsx`)**: Removed the marketing subtitle under `loc.al`, compressed row captions to terse archival labels (`Archived locally · SHA-256`, live tabular sync metric, `Local disk mirror`), shortened switch label to `Show on visit` and CTA to `Enter Feed`.
   - **Offline View (`src/components/OfflineVaultWorkspace.tsx`)**: Streamlined breadcrumb to `Offline`, reduced header metadata strip to `N channels · N blocks · N pruned` (`arena-mono-axis`), removed redundant `Pruned Files` prose and multi-sentence empty-state explanations, and applied `arena-mono-axis` to pruned timestamps.
   - **Settings (`src/components/SettingsWorkspace.tsx`)**: Removed intro paragraphs under `Settings`, `Theme`, `Default Channel View`, `Grid Density`, `Home Splash`, and the guest `Profile` card; added quiet `?` popover for the Twilight solar schedule while preserving GPU-only `animate={{ x: showLandingSplash ? 16 : 0 }}`.
   - **Sync Bridge & Discovery Cache (`src/components/ArenaHubWorkspace.tsx`, `src/components/DiscoveryCacheSettingsPanel.tsx`)**: Removed multi-sentence intro blocks above `Autopilot`, `Sync & Accounts`, `Followed Channels`, `Auto-Prune`, and `Discovery Cache`; replaced `Auto-Prune` prose with single-line tabular metric status (`{online}/{cap} online · Prune @ {high} · Reset to {low}`) and a quiet `?` popover for the 4-check SHA-256 safety gate.
   - **Remaining Workspaces (`ProfileWorkspace.tsx`, `HomeWorkspace.tsx`, `DiscoveryFeedPanel.tsx`, `GroupsWorkspace.tsx`, `SetupWorkspace.tsx`)**: Trimmed verbose empty states and helper sentences to concise archival phrasing (`<= 8` words) with direct actions, standardized page padding rhythm (`px-[65px] py-[35px] max-[520px]:p-[15px]`) and hairline dividers (`border-arena-surface`), and verified Pass 26 `Mirrored` (`localAddedAt`) remains exclusively inside `BlockLightbox.tsx`.
4. **Tests (`src/lib/pass28.test.ts`)**:
   - Added 6 `node:test` suites verifying verbosity removal across 8 workspaces, `isEditableTarget` and `hasOpenModalDialog` guards, `g+<key>` chord routing, single-mount `AppChrome` wiring without duplicate `/` listeners, `arena-mono-axis` & `px-[65px] py-[35px]` archival rhythm, and strict `QuietInfoPopover` scoping to Twilight & Auto-Prune only.

### Exact Verification Outputs (Pass 28)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **186 pass, 0 fail** across 25 files in `1.18s` (all 180 prior tests + 6 new test suites in `src/lib/pass28.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: `0 errors, 0 warnings` (exit code `0`).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 35.6s`, `Generating static pages (24/24)` (exit code `0`).
- **Unresolved Items**: None.

---

## 13. Pass 29 Update — Hotfix: BullMQ Worker Native ESM Bundle (`@aredotna/sdk`) & Public Asset Cleanup

### Summary of Changes
1. **Native Node 22 ESM BullMQ Worker Bundle (`docker/Dockerfile`)**:
   - Switched Stage 3 (`builder`) `esbuild` compilation of `src/worker/index.ts` from CommonJS (`--format=cjs`, `/app/dist-runtime/worker.cjs`) to native ESM (`--format=esm`, `--packages=external`, `--target=node22`, `/app/dist-runtime/worker.mjs`) with a `node:module` `createRequire(import.meta.url)` banner shim so ESM-only `@aredotna/sdk@0.2.0` (`exports["."].import`) and CommonJS packages (`bullmq`, `ioredis`, `pg`, `sharp`, `drizzle-orm`) load together without `ERR_PACKAGE_PATH_NOT_EXPORTED`.
   - Kept `migrate.cjs` unchanged and updated the Stage 3 header comment to reference `migrate.cjs & worker.mjs`.
2. **Container Entrypoint Launch (`docker/entrypoint.sh`)**:
   - Updated the BullMQ worker startup command from `node /app/dist-runtime/worker.cjs &` to `node /app/dist-runtime/worker.mjs &`.
3. **Public Prompt Asset Cleanup (`public/assets/aistudio/`)**:
   - Deleted all 26 pass prompt markdown files (`pass_*.md` / `Pass_*.md`, Pass 1 through Pass 29) from `public/assets/aistudio/` so Next.js no longer serves internal prompt files over HTTP, while leaving `.gitignore` unchanged and retaining existing image assets.
4. **Regression Tests (`src/lib/pass22.test.ts`, `src/lib/pass29.test.ts`)**:
   - Updated Stage 3 worker regex in `src/lib/pass22.test.ts` to assert `--format=esm` and `worker.mjs`.
   - Added `src/lib/pass29.test.ts` (4 `node:test` cases) verifying Dockerfile ESM flags + `createRequire` banner, `entrypoint.sh` `worker.mjs` launch, real `esbuild` compilation + Node 22 ESM module loading of both `@aredotna/sdk` and the compiled `worker.mjs` (verifying `createArenaBridgeWorker` export and zero `require("@aredotna/sdk")`), and zero `pass_*.md` files remaining under `public/assets/aistudio/`.

### Exact Verification Outputs (Pass 29)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **190 pass, 0 fail** across 26 files in `4.19s` (all 186 prior tests + 4 new tests in `src/lib/pass29.test.ts`, including live Node 22 ESM import of the esbuild-compiled `worker.mjs`).
- **ESLint (`npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.
