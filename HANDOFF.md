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

---

## 14. Pass 30 Update — Route-Cache Integrity, Profile/User Inspection & Error Resilience

### Summary of Changes
1. **Route-Cache Hardening & Framework-Free URL Utilities (`src/lib/url-utils.ts`, `src/lib/route-cache.ts`, `src/lib/pass25.test.ts`)**:
   - Added framework-free `safeDecodeParam` and `normalizeUsernameParam` in `src/lib/url-utils.ts` (worker-safe, zero `next/*` imports) and re-exported them from `src/lib/route-cache.ts`.
   - Hardened `src/lib/route-cache.ts` with typed `RouteFetchError` (`status`, `dbUnavailable`, `retryAfterSeconds`, `canInspectOnBridge`), `safeReadJson`, `fetchJsonRoute(url, { signal })`, monotonic `invalidationEpoch` in `invalidateRouteCache` (clearing matching `inflightRequests` and blocking stale pre-mutation write-backs), `defaultShouldCache` / `shouldCache` gating (never caching `null`/`undefined`, error/dbUnavailable sentinels, or rejected promises), `AbortSignal` support in `fetchRouteSWR`, and pure render reads via `getCachedRoute(..., { touch?: boolean })` defaulting to `false` (explicit `{ touch: true }` inside SWR/prefetch and `src/lib/pass25.test.ts`).
2. **Profile Cache-Shape Fix, Ownership Gate & Live Are.na User Inspection (`src/lib/profile-access.ts`, `src/lib/types.ts`, `src/lib/demo-store.ts`, `src/lib/demo-mode.ts`, `src/app/api/users/[username]/route.ts`, `src/components/ProfileWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`)**:
   - Removed the `ProfileFetchResult` `{ profile }` wrapper in `ProfileWorkspace.tsx` so render reads, SWR fetches, and hover prefetches (`createRoutePrefetchHandlers`) all store and read raw `ProfileResponse`.
   - Extracted pure `computeIsViewingOwnProfile` in `src/lib/profile-access.ts` (re-exported by `ProfileWorkspace.tsx`) requiring `authenticated && authUser && data.source !== "arena_remote"` and matching username; reset stale state on `username` changes (`key={decodedUsername}` in `src/app/[username]/page.tsx`) and hid the `Following` tab on `arena-external`.
   - Stripped leading `@` in `/api/users/[username]` and `getDemoProfile`, added live read-only Are.na API v3 fallback (`resolveRemoteArenaUserFallback` with 8s timeout, active in both PostgreSQL production and preview demo modes) returning `ProfileResponse` with `source: "arena_remote"` (or structured `429`/`404` with `canInspectOnBridge: true`), and rendered a compact remote-profile banner (`Viewing live Are.na profile · Not mirrored locally`) with `Open in Bridge` and per-channel `Mirror` actions.
   - Added inspected user profile header card + 0-channel empty state in `ArenaHubWorkspace.tsx` and fixed fallback channel owner attribution (`ch.ownerUsername || ownerUsername`).
   - Updated `getDemoBaseDir()` in `src/lib/demo-mode.ts` to honor both `DEMO_DATA_DIR` and `LOC_AL_DEMO_DIR` so isolated demo tests never pollute `.loc-al-demo/store.json`.
3. **Aligned Route-Cache Callers & Auth Invalidation (`src/components/ChannelWorkspace.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`, `src/components/AuthProvider.tsx`, `src/components/BlockLightbox.tsx`, `src/components/ConnectPopover.tsx`)**:
   - Switched SWR callers to throw `RouteFetchError` on non-2xx responses with `AbortController` / sequence guards, invalidated route cache on sign-out and user identity transitions in `AuthProvider.tsx`, and invalidated `/api/channels`, `/api/feed`, `/api/blocks`, and `/api/users` across `BlockLightbox.tsx`, `ConnectPopover.tsx`, and `TopBar.tsx` mutations.
4. **Safe URL Decoding, Encoded Links, Error Boundaries & Client Fetch Hygiene (`src/lib/arena-bridge-parser.ts`, `src/app/[username]/page.tsx`, `src/app/[username]/following/page.tsx`, `src/app/[username]/[slug]/page.tsx`, `src/app/groups/[slug]/page.tsx`, `src/app/error.tsx`, `src/app/global-error.tsx`, `src/app/not-found.tsx`, `src/components/ChannelTableView.tsx`, `src/components/PresentationMode.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/TopBar.tsx`, `src/components/VaultOverlayProvider.tsx`)**:
   - Replaced bare `decodeURIComponent` with `safeDecodeParam` across dynamic App Router pages and `arena-bridge-parser.ts`.
   - Wrapped dynamic `<Link href>` username/slug segments in `encodeURIComponent(...)` across `ProfileWorkspace`, `BlockLightbox`, `ChannelTableView`, `PresentationMode`, `SearchWorkspace`, and `TopBar`.
   - Added Next.js App Router recovery boundaries (`src/app/error.tsx`, `src/app/global-error.tsx`, `src/app/not-found.tsx`) using `loc.al` branding and `@aredotna/tokens` styling.
   - Replaced unguarded `try/finally` and bare `await res.json()` calls with `try/catch` + `safeReadJson` in `FollowingWorkspace`, `GroupDetailWorkspace`, `HomeWorkspace`, `SearchWorkspace`, `TopBar`, and `VaultOverlayProvider`.
   - Removed `public/assets/aistudio/pass_30_*.md` so Pass 29's zero-prompt-leak invariant remains intact.
5. **Regression Tests (`src/lib/pass30.test.ts`)**:
   - Added 8 `node:test` suites covering profile cache-shape parity, non-caching of `RouteFetchError` & error sentinels, `invalidationEpoch` stale write-back prevention, pure `getCachedRoute` vs `touch: true` LRU promotion, malformed `%` sequence safety (`safeDecodeParam` + `parseArenaInput`), leading `@` stripping (`normalizeUsernameParam` + `getDemoProfile`), `computeIsViewingOwnProfile` ownership checks, and Next.js error/not-found boundaries.

### Exact Verification Outputs (Pass 30)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **198 pass, 0 fail** across 27 files in `3.42s` (all 190 prior tests + 8 new tests in `src/lib/pass30.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 15. Pass 31 Update — Unified Are.na-Grade Settings Hub

### Summary of Changes
1. **Are.na Settings Design Primitives & Profile API Alignment (`src/app/globals.css`, `src/app/api/profile/route.ts`)**:
   - Added token-driven `.arena-settings-*` utilities inside `@layer components` (`arena-settings-shell`, `arena-settings-grid`, `arena-settings-rail`, `arena-settings-column`, `arena-settings-nav-item`, `arena-settings-nav-divider`, `arena-settings-section`, `arena-settings-heading`, `arena-settings-label`, `arena-settings-input`, `arena-settings-textarea`, `arena-settings-actions`, `arena-settings-btn`, `arena-settings-card`) faithfully matching Are.na's 12-column settings grid, sticky left rail with chevrons, 40px flat inputs, and hairline cards across all 4 themes (`light`, `dark`, `dawn`, `dusk`).
   - Updated `PATCH /api/profile` to validate and persist optional `avatarPath` alongside `fullName` in both PostgreSQL and demo preview modes, returning both `{ owner, user }` keys.
2. **Unified `/settings` Hub & Modular Section Components (`src/components/SettingsWorkspace.tsx`, `src/components/settings/*`, `src/components/DiscoveryCacheSettingsPanel.tsx`)**:
   - Rebuilt `SettingsWorkspace.tsx` with a sticky desktop left rail (`.arena-settings-rail`), compact mobile/tablet horizontal scroll-snap pill rail (`<= 900px`), `IntersectionObserver` scroll-spy, URL `#hash` / `?section=<id>` / legacy `?tab=profile|appearance` sync, and shared SWR `/api/sync/status` + `/api/sync/quota` hydration with active-run polling.
   - Created 6 modular section components plus shared metadata/formatters under `src/components/settings/`:
     - `settings-types.ts`: `SETTINGS_NAV_GROUPS`, `SETTINGS_SECTION_IDS`, `isSettingsSectionId`, and relative/upcoming/duration formatters.
     - `GeneralProfileSection.tsx` (`#general`): Display Name, read-only `@username`, optional Avatar URL, guest sign-in card, and right-aligned `Save` action.
     - `AppearanceSplashSection.tsx` (`#appearance`): 4-theme swatches + `Twilight` (with `<QuietInfoPopover>` solar schedule) + `System`, **Default Channel View** (`Grid`/`Table`), **Grid Density** (`Comfortable`/`Compact`), and `Home Splash` card row (`Preview` + GPU-only switch).
     - `ArenaConnectionSection.tsx` (`#arena-connection`): Connected `@handle`, OAuth/PAT scope & encrypted status, `Sync Now`, collapsible `Sync options` (`Force full re-scan`, `Pull only`, `Push only`, `Repair attribution`), and inline `Manage token` / `Disconnect` disclosure.
     - `AutopilotChannelsSection.tsx` (`#autopilot`): Single `Are.na Sync Interval` radio group, `Auto-mirror newly created local channels` toggle (removed duplicate Auto-Prune interval), conditional `Sync Conflicts` panel, `My Synced Channels` table (with `ch.ownerUsername || ownerUsername` links), `Followed Channels` table, and compact `Recent Sync Runs` (5 rows + `Show all`).
     - `AutoPruneQuotaSection.tsx` (`#auto-prune`): Online quota meter + tabular metric strip (`Prune @` / `Reset to` + `<QuietInfoPopover>` 4-check SHA-256 safety gate), `Enable auto-pruning`, `Online Cap`/`High-Water`/`Low-Water` inputs, single canonical `Auto-Prune Check Interval` radio group, accessible `LiquidGlassSurface` `Dry-Run Preview` modal, Archived Local-Only restore table, and `Pruned Files` link (`/offline?view=pruned`).
     - `SystemArchiveSection.tsx` (`#system`): Hairline card links to `/tokens`, `/offline`, `/bridge`, and `Sign out`.
   - Refactored `DiscoveryCacheSettingsPanel.tsx` (`#discovery-cache`, dynamically loaded with `ssr: false`) to use `.arena-settings-*` primitives and `safeReadJson`.
3. **Slimmed `/bridge` & Route Compatibility (`src/components/ArenaHubWorkspace.tsx`, `src/app/bridge/page.tsx`, `src/app/settings/sync/page.tsx`)**:
   - Removed Tab 2 (`Sync & Accounts`) and Tab 3 (`Quota & Cache`) configuration forms from `ArenaHubWorkspace.tsx`, focusing `/bridge` strictly on **Are.na Browse & Mirror** with a single `Sync Settings →` header link to `/settings#autopilot` and client `#discovery-cache` hash redirect.
   - Added server-side redirects in `src/app/bridge/page.tsx` (`?tab=sync` -> `/settings#autopilot`; `?tab=storage` / `?tab=quota` -> `/settings#auto-prune`) and updated `src/app/settings/sync/page.tsx` -> `/settings#autopilot`.
4. **Navigation Link Updates & Dead-Code Cleanup**:
   - Updated `GLOBAL_CHORD_ROUTES.b` (`src/lib/global-shortcuts.ts`, `src/hooks/use-global-shortcuts.ts`) and desktop `TopBar.tsx` primary link to `/bridge`; updated sync/quota/cache status links across `TopBar.tsx` profile menu, `VaultOverlayProvider.tsx`, `OfflineVaultWorkspace.tsx` (fixing broken `/bridge?tab=quota` -> `/settings#auto-prune`), `DiscoveryFeedPanel.tsx` (`/settings#discovery-cache`), `ChannelHeader.tsx`, `NotificationsWorkspace.tsx`, `ArenaConnectModal.tsx`, `BlockCard.tsx`, `SetupWorkspace.tsx`, and `src/app/api/arena/notifications/route.ts`.
   - Deleted orphaned `src/components/ProfileSettingsModal.tsx` and removed `public/assets/aistudio/Pass_31_*.md`.
5. **Regression & Unit Tests (`src/lib/pass31.test.ts`, `src/lib/pass19.test.ts`, `src/lib/pass24.test.ts`, `src/lib/pass25.test.ts`, `src/lib/pass27.test.ts`, `src/lib/pass28.test.ts`)**:
   - Updated static file inventories and redirect/chord assertions in prior pass tests to reflect the modular settings architecture and `/bridge` slimming.
   - Added 6 `node:test` suites in `src/lib/pass31.test.ts` validating all 7 anchored sections, CSS primitives, zero duplicate auto-prune intervals, `#appearance` view/density + `/api/profile` `avatarPath`, legacy route redirects, slimmed `/bridge`, and zero stale `/bridge?tab=*` links or orphaned `ProfileSettingsModal.tsx`.

### Exact Verification Outputs (Pass 31)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **204 pass, 0 fail** across 28 files in `5.59s` (all 198 prior tests + 6 new tests in `src/lib/pass31.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 16. Pass 32 Update — Duplicate-Button Purge & Smooth Expanding `EditToggleModal`

### Files Created / Modified
- **Created**:
  - `src/components/EditToggleModal.tsx`: Shared portaled modal (`createPortal` + `AnimatePresence`) built on passive `<LiquidGlassSurface variant="modal" interactiveSheen={false}>`, wired with `useModalAccessibility` (reference-counted scroll lock, focus trap, LIFO `Escape`, focus restoration), responsive desktop modal (`glassModalVariants`, `sm`/`md`/`lg`) vs. mobile `<= 520px` bottom sheet (`sheetBottomVariants`, `.arena-sheet-handle`, safe-area inset, `44px` touch targets), `layer="workspace"` (`z-[60]`) vs. `layer="nested"` (`z-[75]`), structured `sections`, optional `footer`, and inline two-step `dangerZone`.
  - `src/lib/pass32.test.ts`: 9 `node:test` verification assertions covering `EditToggleModal`, centralized `AppChrome` modal triggers, responsive `TopBar` menu gating, Home/Discovery/Channel/Profile/Lightbox/Offline Vault cleanups, `BlockCard` semantics & hover gating, `ConnectPopover` `z-[25]` layering, mobile dock padding, and `BlockLightbox` `Escape` guard.
- **Modified**:
  - `src/app/globals.css`: Added GPU-composited `.arena-edit-modal-sheet` (`will-change: transform, opacity; contain: layout style paint;` with `prefers-reduced-motion` reset) and `.arena-sheet-handle`.
  - `src/components/AppChrome.tsx` & `src/components/TopBar.tsx`: Exposed `openNewChannel()` and `openArenaConnect()` on `AppChromeContext` backed by the single `<NewChannelModal />` and `<ArenaConnectModal />` instances in `TopBar.tsx`; responsively gated desktop-duplicated profile menu links (`Are.na Groups` `lg:hidden`, `Offline View` `md:hidden`, `Notifications` & guest `Sign in` `min-[521px]:hidden`) while keeping `Sync Settings` (`/settings#autopilot`) visible on desktop alongside `Bridge` (`/bridge`).
  - `src/components/HomeWorkspace.tsx` & `src/components/DiscoveryFeedPanel.tsx`: Deleted duplicate `<NewChannelModal />` / `<ArenaConnectModal />` mounts, removed duplicate Home header `@username · Sync` / `Connect Are.na` buttons and duplicate Discovery top/mobile `Load more` & top `Connect Are.na` buttons, wired empty-state CTAs to `openNewChannel` / `openArenaConnect`, kept `Cache settings` accessible on both desktop and mobile, and lowered `ConnectPopover` / `BridgeConnectPopover` wrappers to `z-[25]`.
  - `src/components/ChannelHeader.tsx`, `src/components/ChannelWorkspace.tsx` & `src/components/BlockCard.tsx`: Replaced inline channel edit form, inline mirror removal confirmation, standalone `Export ▾` dropdown, and duplicate header sync link with single quiet `Edit` (owner) / `Manage` (external) triggers opening `EditToggleModal`; hid Sort `<select>` in `Table` view; lowered `ConnectPopover` wrappers to `z-[25]`; replaced nested `<Link>` inside `BlockCard` `[role="button"]` with a non-interactive `<span>`; gated hover Pin/Disconnect buttons to fine-pointer desktop (`[@media(hover:hover)_and_(pointer:fine)]:inline-flex`); added `max-[520px]:pb-[78px]` mobile dock clearance to `ChannelWorkspace`.
  - `src/components/ProfileWorkspace.tsx`: Removed competing `New Channel` CTA, duplicate `<NewChannelModal />` mount, and persistent resting `Remove local mirror` card footers; added single `Edit Profile` button opening Profile `EditToggleModal` (Display Name via `PATCH /api/profile`, 4-theme switcher via `useTheme()` + `COLORS`, and `All Settings →` link to `/settings#general`); added `max-[520px]:pb-[78px]` mobile dock clearance.
  - `src/components/BlockLightbox.tsx`: Replaced `···` overflow menu, duplicate `Permalink` link, inline edit/restore/push/delete forms with a single `Edit` button beside `Connect →` opening nested `EditToggleModal` (`layer="nested"`, `z-[75]` with `Details`, `Sync & Archive`, and `Delete block` Danger Zone); guarded `Escape` & arrow key listeners with `if (editModalOpen) return;`.
  - `src/components/OfflineVaultWorkspace.tsx`: Replaced header link cluster (`Splash Screen · Sync Settings · Are.na View →`) with single `Manage` button opening `EditToggleModal` (local index summary + refresh, `/settings#autopilot` & `/settings#auto-prune` links, Open Splash Screen + startup toggle); removed redundant 3rd `Inspect` button on pruned rows.
- **Deleted**:
  - `public/assets/aistudio/pass_32_duplicate_button_purge_and_edit_toggle_modal_e9caf717.md` (Pass 29 prompt-leak hygiene).

### Verified Exports & Routes
- `EditToggleModal` (`src/components/EditToggleModal.tsx`), `useAppChrome().openNewChannel` & `useAppChrome().openArenaConnect` (`src/components/AppChrome.tsx`), `TopBarShortcutsHandle` (`src/components/TopBar.tsx`), and all existing routes (`/`, `/[username]`, `/[username]/[slug]`, `/block/[id]`, `/offline`, `/settings`, `/bridge`).

### Exact Verification Outputs (Pass 32)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **213 pass, 0 fail** across 29 files in `6.61s` (all 204 prior tests + 9 new tests in `src/lib/pass32.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 17. Pass 33 Update — Refined Passive Optical FX (Zero Mouse-Chasing) & Frontend Frame-Pacing

### Files Created / Modified
- **Created**:
  - `src/lib/pass33.test.ts`: 9 `node:test` verification suites covering zero pointer-chasing in `LiquidGlassSurface`, retired global scroll/wheel/touchmove listeners in `liquid-glass-engine.ts`, calibrated 4-theme passive optical CSS tokens & `contain-intrinsic-size: auto 280px;` in `globals.css`, dynamic loading & `/api/channels` slimming in `HomeWorkspace`, RAF CSS-var divider drag & settled visibility-aware push-job polling in `BlockLightbox`, ID-based `React.memo` `BlockCard` callbacks & zero mount cache replays across `ChannelWorkspace`/`ProfileWorkspace`/`SearchWorkspace`, menu-gated `TopBar` document listeners, progressive `IntersectionObserver` infinite scroll + hoisted prefetch maps in `OfflineVaultWorkspace`, and visibility-aware settled `setTimeout` polling + decoupled `/api/sync/quota` fetches in `ArenaHubWorkspace` & `SettingsWorkspace`.
- **Modified**:
  - `src/components/LiquidGlassSurface.tsx` & `src/lib/liquid-glass-engine.ts`: Stripped `onPointerMove`/`onPointerLeave` spotlight tracking, `getBoundingClientRect()` layout reads, `useId`/ticker registration effects, and `.arena-glass-sheen-reactive` layers while preserving deprecated optional `interactiveSheen?: boolean` as a safe no-op; retired global `window` `scroll`/`wheel`/`touchmove` listener attachment and `--glass-spot-x`/`--glass-spot-y` DOM writes so `getLiquidGlassTicker()` unconditionally returns the zero-overhead `noopController`.
  - `src/app/globals.css`: Deleted `.arena-glass-sheen-reactive*`, `--glass-spot-x/y`, and `--arena-glass-spot*` rules; replaced reactive optical variables with calibrated 4-theme (`light`, `dark`, `dawn`, `dusk`) passive optical tokens (`--arena-glass-bar-filter`, `--arena-glass-popover-filter`, `--arena-glass-modal-filter` with zero `brightness()`, `--arena-glass-rim-top`, `--arena-glass-bevel-top`, `--arena-glass-rim-bottom`, `165deg` `--arena-glass-sheen`); added `isolation: isolate; contain: paint style;` to glass surfaces; updated `.arena-block-cell` to `contain-intrinsic-size: auto 280px;`.
  - `src/components/HomeWorkspace.tsx`: Dynamically imported `BlockLightbox` and `DiscoveryFeedPanel` via `next/dynamic(..., { ssr: false, loading: () => null })` (empty fallback per user preference); slimmed `HOME_CHANNELS_KEY` to `"/api/channels"` (omitting `?includePreviews=true`).
  - `src/components/BlockLightbox.tsx`: Cached container right edge on `pointerdown` and updated `--sidebar-width` directly on `layoutRef.current` inside a single `requestAnimationFrame` during divider drag (zero React re-renders per pixel, committing on `pointerup`); refactored push-job polling to visibility-aware (`document.hidden`/`visibilitychange`) settled `setTimeout` with `AbortController`.
  - `src/components/BlockCard.tsx`, `src/components/ChannelWorkspace.tsx`, `src/app/[username]/[slug]/page.tsx`, `src/components/ProfileWorkspace.tsx`, & `src/components/SearchWorkspace.tsx`: Refactored `BlockCard` callbacks (`onTogglePin`, `onDisconnect`, `onDragStart`, `onDragOver`, `onDragLeave`, `onDrop`) to accept/emit `connectionId` for stable `useCallback` identity across `React.memo` boundaries; keyed `ChannelWorkspace` by `decodedSlug` in `[username]/[slug]/page.tsx`; removed redundant mount `setTimeout` cache replays in `ChannelWorkspace` and `ProfileWorkspace` (only revalidating silently when stale); memoized search page block lists and open handlers in `SearchWorkspace`.
  - `src/components/ArenaHubWorkspace.tsx` & `src/components/SettingsWorkspace.tsx`: Replaced overlapping `setInterval` loops with visibility-aware (`document.hidden` + `visibilitychange`) recursive settled `setTimeout` polling with `AbortController`; decoupled `/api/sync/quota` from active sync-run polling in `SettingsWorkspace` (refreshing quota on mount, `#auto-prune` activation, and sync-run completion).
  - `src/components/OfflineVaultWorkspace.tsx`: Implemented continuous infinite scroll via `InfiniteScrollSentinel` (`IntersectionObserver`) + `useInfiniteScrollBatch` across Pruned Files (36), Local Channels (24), and Local Blocks (36) per user preference; hoisted and memoized `channelPrefetchMap` (`createRoutePrefetchHandlers`).
  - `src/components/TopBar.tsx`: Gated global `document` `mousedown`/`keydown` listeners on `anyMenuOpen`.
  - `src/lib/pass25.test.ts` & `src/lib/pass27.test.ts`: Updated `.arena-block-cell` (`auto 280px`) and passive optical CSS assertions to align with Pass 33.
- **Deleted**:
  - `public/assets/aistudio/Pass_33_Passive_Optical_Fx_And_Frontend_Frame_Pacing_c9f27fd2.md` (Pass 29 zero-prompt-leak hygiene).

### Verified Exports & Routes
- `LiquidGlassSurface` (`src/components/LiquidGlassSurface.tsx`), `getLiquidGlassTicker` & `LiquidGlassTicker` (`src/lib/liquid-glass-engine.ts`), `BlockCard` (`src/components/BlockCard.tsx`), and all existing App Router routes (`/`, `/[username]`, `/[username]/[slug]`, `/block/[id]`, `/offline`, `/settings`, `/bridge`, `/search`).

### Exact Verification Outputs (Pass 33)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **222 pass, 0 fail** across 30 files in `3.54s` (all 213 prior tests + 9 new tests in `src/lib/pass33.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 18. Pass 34 Update — PostgreSQL Query Speed, Pool/Migration Safety, Bridge Resilience & API Hardening

### Files Created / Modified
- **Created**:
  - `src/lib/serializers.ts`: Shared `BLOCK_SUMMARY_COLUMNS` Drizzle column projection (`BlockSummaryRow`) omitting heavyweight `searchTsv` and `arenaSnapshotJson` columns on hot list/feed/search/export paths.
  - `src/lib/pass34.test.ts`: 8 `node:test` verification suites covering `parseJsonBody` HTTP 400 validation, `arenaBridgeErrorResponse` 429 `Retry-After` / 503 Redis unavailable handling, `createArenaV3Fetch` interactive 429 fast-fail + `AbortSignal.timeout`, `ArenaDualBucketRateLimiter` exhaustion `ArenaRateLimitError`, media auth 60s LRU cache & invalidation, `BLOCK_SUMMARY_COLUMNS` omission of `searchTsv`/`arenaSnapshotJson`, `evaluatePruneSafetyGate` lightweight boolean flags, and structural checks for pool error handling, advisory migration lock, all 7 new indexes, `ROW_NUMBER()` preview CTEs, transactional chunked deletion, singleton Redis health ping, worker lock/shutdown hardening, and `?skipRemoteProbe=1`.
- **Modified**:
  - **DB Pool, Advisory Lock, Indexes & Media Auth LRU**:
    - `src/db/index.ts`: Attached `nextPool.on("error", ...)` listener and cached `globalForDb.__locAlPool` / `__locAlDb` unconditionally in both production and development.
    - `src/db/migrate.ts` & `src/db/schema.ts`: Added `SELECT pg_advisory_xact_lock(7420193841)` immediately after `BEGIN;` and mirrored 7 new indexes (`connections_connected_at_idx`, `blocks_created_at_idx`, `users_lower_username_idx`, `discovery_items_arena_block_id_idx`, `arena_http_cache_key_prefix_idx`, `channels_arena_slug_idx`, `connections_channel_sync_state_idx`).
    - `src/lib/media-access.ts` & `src/app/api/media/[...key]/route.ts`: Added 60s bounded 1000-entry public-media auth LRU cache (`getCachedMediaAuth`, `setCachedMediaAuth`, `invalidateMediaAuthCache`), `If-None-Match` (`304`) fast-path before PostgreSQL, and HTTP `503` + `Retry-After: 2` on transient DB errors (never failing closed `404`); invalidated cache on channel visibility/delete, connection create/delete, and followed-channel removal.
  - **Hot-Path Queries, Previews CTE, Search & Quota Speed**:
    - `src/app/api/channels/route.ts` & `src/app/api/users/[username]/route.ts`: Bounded channel preview queries with parameterized `ROW_NUMBER() OVER (PARTITION BY c.channel_id ...) <= 4` SQL CTEs, parallelized queries with `Promise.all`, and batched `GROUP BY` counts.
    - `src/app/api/channels/[slug]/route.ts`, `src/app/api/feed/route.ts`, `src/app/api/blocks/route.ts`, `src/app/api/blocks/[id]/route.ts`, `src/app/api/export/[slug]/route.ts`, `src/app/api/feed/discovery/route.ts`: Adopted `BLOCK_SUMMARY_COLUMNS`, parallelized independent queries, batched `GROUP BY` connection counts, and added optional `?page=&per=` pagination on `GET /api/channels/[slug]`.
    - `src/app/api/sync/status/route.ts`: Parallelized independent status queries via `Promise.all`, merged `blockCounts` + `externalBlockCounts` into a single `blocks` scan, and replaced 4 correlated subqueries with 1 grouped `connections` aggregate (`FILTER (WHERE sync_state = ...)`).
    - `src/app/api/search/route.ts`: Adopted `BLOCK_SUMMARY_COLUMNS`, parallelized queries + batched counts, removed `coalesce(..., '')` wrappers in `WHERE` predicates so raw-column `%` / `ILIKE` engages `gin_trgm_ops` indexes, and added 60s TTL (`TRIGRAM_NEGATIVE_TTL_MS = 60_000`) to the negative `pg_trgm` cache.
    - `src/lib/quota-pruner.ts`, `src/app/api/sync/quota/route.ts`, `src/components/SettingsWorkspace.tsx`: Parallelized `loadUserQuotaContext`, replaced external block scan with `count(distinct blocks.id)::int`, omitted `contentMd`/`arenaSnapshotJson` from candidate scan (on-demand snapshot fetch when mirroring media), cached remote Are.na block-count probe for 90s in `arena_http_cache` on Settings open while skipping outbound probes via `?skipRemoteProbe=1` on routine polls, removed serial disk SHA-256 hashing from read-only `getQuotaSummaryForUser`, and bounded disk verification concurrency (4) in dry-run.
  - **Are.na Client, Rate Limiter, Bridge Core, Queue & Worker Resilience**:
    - `src/lib/arena-v3-client.ts`: Added `DEFAULT_ARENA_FETCH_TIMEOUT_MS` (20s), `DEFAULT_ARENA_S3_UPLOAD_TIMEOUT_MS` (60s), `composeTimeoutSignal`, and `mode?: "interactive" | "background"` (`interactive` fast-fails 429 with `maxRetries: 0`; `background` retains retry backoff).
    - `src/lib/arena-ratelimit.ts`: Threw `ArenaRateLimitError` (429 + `Retry-After`) if `acquireSingleBucket` exhausts all 8 attempts.
    - `src/lib/arena-bridge-core.ts`: Made `matchChannel` case-insensitive (`lower(arena_slug)` / `lower(slug)`) and `ownerSlug`-aware; passed `{ mode: "interactive" }` in `inspectArenaTarget`.
    - `src/lib/queue.ts` & `src/worker/index.ts`: Replaced per-call `new Redis()` health checks with a reused singleton (`__locAlHealthRedis`) + 5s ping TTL (`REDIS_HEALTH_TTL_MS`) and exported `closeQueueConnections()`; configured BullMQ `Worker` with `lockDuration: 120_000`, `stalledInterval: 60_000`, `maxStalledCount: 2` and graceful shutdown awaiting `worker.close()`, `closeQueueConnections()`, and `pool.end()`.
  - **API Hardening & Standardized Helpers**:
    - `src/lib/api-helpers.ts`: Added `parseJsonBody<T>(request)` (-> HTTP 400 on malformed JSON) and `arenaBridgeErrorResponse(error)` (-> HTTP 429 + `Retry-After` + `retryAfterSeconds`, or HTTP 503 on Redis/DB unavailability).
    - Standardized `parseJsonBody`, `arenaBridgeErrorResponse`, `{ mode: "interactive" }`, demo/DB guards, and write-scope checks across `channels`, `channels/[slug]`, `blocks`, `blocks/[id]`, `connections`, `comments`, `profile`, `sync/resolve`, `sync/prune/run`, `sync/repair-ownership`, `sync/followed/[id]` (transactional `db.transaction` + `<= 1000` `chunkArray` `inArray` + post-commit unlink), `feed/discovery/load-more`, `bridge/{connect,push,sync,inspect}`, and `arena/{following,groups,groups/[slug],groups/[slug]/invite,notifications,notifications/read,notifications/[id]/read,feed}`.
- **Deleted**:
  - `public/assets/aistudio/Pass_34_Postgres_Speed_Bridge_Resilience_And_Api_Hardening_efbd2fde.md` (Pass 29 zero-prompt-leak hygiene).

### Verified Exports & Routes
- `BLOCK_SUMMARY_COLUMNS` & `BlockSummaryRow` (`src/lib/serializers.ts`), `parseJsonBody` & `arenaBridgeErrorResponse` (`src/lib/api-helpers.ts`), `getCachedMediaAuth` / `setCachedMediaAuth` / `invalidateMediaAuthCache` (`src/lib/media-access.ts`), `closeQueueConnections` (`src/lib/queue.ts`), `DEFAULT_ARENA_FETCH_TIMEOUT_MS` / `DEFAULT_ARENA_S3_UPLOAD_TIMEOUT_MS` / `ArenaClientMode` (`src/lib/arena-v3-client.ts`), and all App Router API & worker entrypoints.

### Exact Verification Outputs (Pass 34)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **230 pass, 0 fail** across 31 files in `5.02s` (all 222 prior tests + 8 new tests in `src/lib/pass34.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 19. Docker, GitHub Actions CI, Node 22 Boot & Windows PowerShell 5.1 Audit

### Files Created / Modified
- **Created**:
  - `src/lib/docker-ci.test.ts`: 4 `node:test` verification suites locking down Issue 1 (Buildx strictly before GHCR login, explicit `ghcr.io` registry, `contents: read` / `packages: write` permissions, Node 24 action majors `@v4`/`@v6`/`@v7`), Issue 2 (esbuild metafile assertions guaranteeing zero `next/*` or `server-only` externals in both `worker.mjs` and `migrate.cjs`, live Node 22 ESM/CJS import smoke checks with eval-mode guard, Dockerfile Stage 4 smoke gate, migration pool `.finally()` cleanup, `entrypoint.sh` early signal traps & `sh -n` syntax validation), and Issue 3 (100% pure ASCII with zero BOM across all `docker/*` and workflow files, plus PowerShell 5.1 multi-line JSON join and `--force-recreate`).
- **Modified**:
  - `docker/Dockerfile`: Added a fast Stage 4 (`runner`) Node 22 runtime smoke test verifying both native ESM `import('/app/dist-runtime/worker.mjs')` and CommonJS `require('/app/dist-runtime/migrate.cjs')` succeed against the final merged `node_modules` before shipping an image.
  - `src/worker/index.ts`: Hardened `isDirectExecution` to use canonical ESM `import.meta.url` comparison and `process.execArgv` eval-mode detection so build-time/test `node -e` imports never accidentally invoke `main()`.
  - `src/db/migrate.ts`: Added `isEvalMode` guard and moved `pool.end().catch(() => {})` into `.finally()` so failed startup migrations exit immediately between entrypoint retries instead of lingering on idle pool timers.
  - `docker/entrypoint.sh`: Registered `SIGTERM`/`SIGINT`/`SIGHUP`/`SIGQUIT` traps before the startup PostgreSQL migration retry loop, checked `SHUTTING_DOWN` on retry iterations with interruptible sleep, and initialized `WEB_EXIT=0` / `WORKER_EXIT=0` cleanly under `set -eu`.
  - `docker/install-jellyserve.ps1` & `docker/update-jellyserve.ps1`: Fixed Windows PowerShell 5.1 `ConvertFrom-Json` multi-line `string[]` parsing by joining `docker inspect` output with `` -join "`n" `` before piping to `ConvertFrom-Json`; added `--force-recreate` to `-PullImage` updates in `update-jellyserve.ps1`; verified 0 non-ASCII bytes and 0 BOMs.
  - `docker/docker-compose.snippet.yml`: Replaced the remaining UTF-8 em-dash on line 1 with plain ASCII `-` so every file in `docker/` is 100% pure ASCII.
  - `.github/workflows/docker-publish.yml`: Added `Clear default Docker Hub auth state` (`docker logout || true` + `rm -f ~/.docker/config.json`) immediately before `Set up Docker Buildx`; configured `docker/setup-buildx-action@v4` with `driver-opts: image=mirror.gcr.io/moby/buildkit:buildx-stable-1` and `buildkitd-config-inline` mirroring `docker.io` to `mirror.gcr.io`; kept GHCR `docker/login-action@v4` after Buildx with `registry: ${{ env.REGISTRY }}` (`ghcr.io`), `contents: read` + `packages: write`, GHA cache, and Node 24 action majors (`@v4`/`@v6`/`@v7`).

### Exact Verification Outputs
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **234 pass, 0 fail** across 32 files in `9.56s` (including `src/lib/docker-ci.test.ts` validating auth-reset ordering and `mirror.gcr.io` Buildx mirroring).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 20. Pass 35 Update — TopBar Dropdown Visibility, Active Route Highlighting, Profile Navigation Race, First-Visit Splash & Continuous Infinite Scroll

### Files Created / Modified
- **Created**:
  - `src/components/InfiniteScrollSentinel.tsx`: Shared `useInfiniteScrollBatch` hook and `IntersectionObserver`-backed `InfiniteScrollSentinel` (with `triggerKey` re-observation for automatic tall-viewport fill).
  - `src/lib/pass35.test.ts`: 6 `node:test` unit and static regression tests covering `.arena-liquid-glass-bar` overflow safety, `TopBar` `usePathname()` active-link state, `fetchRouteSWR` single-flight abort recovery, `ProfileWorkspace`/`ChannelWorkspace` cache-hit state sync, `VaultOverlayProvider` first-visit splash commit ordering, and continuous infinite scroll across all 6 workspaces.
- **Modified**:
  - `src/app/globals.css`: Changed `.arena-liquid-glass-bar` from `contain: paint style;` to `contain: style;` (preserving `isolation: isolate;` and keeping `contain: paint style;` on elevated modals/popovers) so desktop TopBar dropdown popovers (`Search`, `New +`, `Notifications`, `Profile`) are no longer clipped to the 55px bar.
  - `src/components/TopBar.tsx`: Added `usePathname()` so `Bridge`, `Offline`, and `Groups` share identical quiet resting styling and apply active highlight (`font-medium text-arena-fg` + `aria-current="page"`) strictly when the active route matches.
  - `src/lib/route-cache.ts`: Added `isAbortError` recovery in `fetchRouteSWR` so coalesced callers with live signals transparently retry when an earlier unmounted caller aborts a shared in-flight promise.
  - `src/components/ProfileWorkspace.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/HomeWorkspace.tsx`: Decoupled shared `fetchJsonRoute` SWR fetchers from effect-local abort signals and added `queueMicrotask` cache-hit state synchronization in `ProfileWorkspace` and `ChannelWorkspace` so client-side profile and channel navigation never stalls until reload.
  - `src/components/VaultOverlayProvider.tsx`: Moved `evaluatedHomeVisitRef.current = true` and `markSessionSplashSeen()` inside the `setTimeout` open callback so effect re-runs during hydration/StrictMode never burn the session flag before the splash opens.
  - `src/components/DiscoveryFeedPanel.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`: Standardized on shared `useInfiniteScrollBatch` + `InfiniteScrollSentinel` continuous infinite scroll (removing `PaginationBar` slicing from Discover, Home Feed, Channels, Profiles, and Search, and chaining remote cursor loading automatically in Discover and Home Feed).
  - `src/lib/pass33.test.ts`: Updated `.arena-liquid-glass-bar` containment assertion to enforce `contain: style;` without `paint` clipping and aligned `OfflineVaultWorkspace` observer coverage with shared `InfiniteScrollSentinel`.

### Exact Verification Outputs (Pass 35)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **240 pass, 0 fail** across 33 files in `9.37s` (all 234 prior tests + 6 new tests in `src/lib/pass35.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 21. Pass 36 Update — Exact Are.na Identity Mirroring & Zero-Snap Popovers / Profile Transitions

### Files Created / Modified
- **Created**:
  - `src/lib/arena-identity.ts`: Worker-safe helper (`RESERVED_LOCAL_USERNAMES`, `sanitizeExactArenaUsername`, `syncLocalUserWithArenaIdentity`) preserving exact Are.na user slugs verbatim (including em-dashes `—`, en-dashes `–`, hyphens, dots, and Unicode) and mirroring exact Are.na username, display name, and `arenaUserId` onto the local `users` row with reserved-route and collision safety.
  - `src/lib/pass36.test.ts`: 6 `node:test` unit and static regression tests covering Unicode-dash slug preservation & reserved-route rejection, `parseArenaInput` em-dash/en-dash handle & channel parsing, demo-store Are.na identity mirroring, auth/sync/profile/login wiring, zero-scale popover motion & persistent GPU layer CSS, and `TopBar` prefetch/origin + `ProfileWorkspace` skeleton.
- **Modified**:
  - `src/app/api/auth/arena/pat/route.ts`, `src/app/api/auth/arena/callback/route.ts`, `src/lib/auth.ts`, `src/lib/sync-engine.ts`, `src/lib/demo-arena-cred.ts`, `src/lib/demo-store.ts`: Automatically mirror exact Are.na username and display name onto the local user on PAT connect, OAuth callback, pull sync, and existing-session self-heal (plus demo-mode owner channel alignment).
  - `src/app/api/auth/login/route.ts`, `src/app/api/users/[username]/route.ts`, `src/lib/arena-bridge-parser.ts`: Resolve local accounts by either `users.username` or connected `arena_credentials.arena_username` (stripping optional leading `@`) and support Unicode-dash handles (`—`, `–`) across `@handle` and `owner/slug` Bridge parsing.
  - `src/lib/motion.ts` & `src/app/globals.css`: Removed `scale` jitter from `glassPopoverVariants` and `glassPopoverUpVariants` in favor of crisp `opacity` + vertical glide (`ease: [0.16, 1, 0.3, 1]`, `duration: 0.16`) and added persistent GPU compositor hints (`will-change: transform, opacity; backface-visibility: hidden; transform: translateZ(0);`) on `.arena-liquid-glass-subtle` (preserving `isolation: isolate;` and `contain: paint style;`) to eliminate backdrop-filter settle snapping.
  - `src/components/TopBar.tsx`: Anchored desktop/mobile popovers (`origin-top-right`, `origin-top`, `origin-bottom`, `origin-bottom-right`), closed open menus synchronously on `pathname` change, closed `desktopCreateOpen` when toggling bell/profile orbs, deduplicated identical Are.na handles in the profile menu header, and attached `createRoutePrefetchHandlers(profileRouteKey(...))` to `Profile Index`.
  - `src/components/ProfileWorkspace.tsx`: Replaced the single-line `"Loading profile..."` placeholder with a geometry-matched profile header + tabs + 3-column card skeleton and removed leftover `page: null` query resets.

### Exact Verification Outputs (Pass 36)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **246 pass, 0 fail** across 34 files in `8.62s` (all 240 prior tests + 6 new tests in `src/lib/pass36.test.ts`, including Node 22 esbuild ESM/CJS worker bundle smoke tests).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 22. Pass 37 Update — Unified Are.na Margins, 3-Tier Visual Spacing & Density, 4-Slot Mobile Pill Dock, Explore/Home Lightbox Fix & Full Interactive Button Audit

### Files Created / Modified
- **Created**:
  - `src/lib/pass37.test.ts`: 6 `node:test` unit and static regression suites covering 3-tier `GridDensityPreference` (`compact | comfortable | spacious`), density & semantic modal/hover/gray CSS tokens, unified `.arena-page-shell` margins across all 10 workspaces, borderless desktop search & 4-slot floating mobile pill dock without mobile Notifications, query-preserving `buildLightboxHashUrl` + unified `LightboxNavProvider`, and DangerZone/Connect/hover-bar button integrity.
- **Modified**:
  - `src/lib/types.ts`, `src/db/schema.ts`, `src/db/migrate.ts`, `src/app/api/auth/preferences/route.ts`: Expanded `GridDensityPreference` to `"compact" | "comfortable" | "spacious"` with idempotent `ALTER TYPE grid_density ADD VALUE IF NOT EXISTS 'spacious';`.
  - `src/app/layout.tsx`, `src/components/AuthProvider.tsx`, `src/components/settings/AppearanceSplashSection.tsx`, `src/components/SetupWorkspace.tsx`: Added anti-FOUC `loc-al-density` bootstrap, `applyDensityPreference()` root `data-density` + guest `localStorage` persistence, and 3-column `Visual Spacing & Density` picker.
  - `src/app/globals.css`: Added 3-tier density variables (`--arena-page-px`, `--arena-page-pt` with safe-area mobile breathing room, `--arena-section-gap`, `--arena-grid-gap-x`, `--arena-grid-gap-y`), `.arena-page-shell`, `.arena-liquid-glass-pill`, and defined missing semantic tokens (`--arena-surface-hover`, `--arena-danger`, `--arena-danger-bg`, `--arena-radius-2`, `--arena-radius-pill`) plus Tailwind `@theme inline` mappings (`--color-arena-surface-hover`, `--color-arena-gray-1`, `--color-arena-gray-2`, `--color-arena-danger`, `--color-arena-danger-bg`) so DangerZone confirmation buttons render cleanly across all 4 themes.
  - `src/components/TopBar.tsx`: Removed desktop search focus box & `<kbd>/</kbd>`; kept desktop `New +` dropdown; consolidated `Sync Bridge`, `Offline Vault`, and `Are.na Groups` into both desktop and mobile Avatar menus with `Notifications` strictly in the desktop Avatar menu; upgraded mobile (`<=520px`) dock to a 4-slot floating pill (`Logo`, `Search`, `+`, `Avatar`).
  - `src/components/HomeWorkspace.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`: Applied unified `.arena-page-shell` margins and mobile dock clearance (`max-[520px]:pb-[86px]`) across all workspaces and removed double padding in embedded `DiscoveryFeedPanel`.
  - `src/lib/pagination.ts`, `src/components/LightboxNavProvider.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/BlockLightbox.tsx`: Added `buildLightboxHashUrl()` (`#block=<id>`) so opening blocks on Explore, Feed, Channel, Profile, Search, Offline, Bridge, or Group Detail never mutates pathname/query params or wipes `useSearchParams()`; unified Explore & local lightbox hosting in `LightboxNavProvider`; added `onNavigate` (`dismissWithoutBack`) so internal lightbox `<Link>` clicks never race `window.history.back()`.
  - `src/components/EditToggleModal.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/ConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/ChannelHeader.tsx`, `src/components/BlockCard.tsx`, `src/components/ChannelTableView.tsx`, `src/components/ArenaHubWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`: Fixed DangerZone confirmation reset and pointer styling, expanded mirror-removal cache invalidation (`channelRouteKey`, `/api/sync/status`, `/api/sync/quota`), guarded Connect popovers against trigger re-open races via `data-connect-trigger="true"`, ensured card hover overlays are `pointer-events-none` (controls `pointer-events-auto`), and standardized card popover z-index (`z-[25]`).
  - `src/lib/pass28.test.ts`, `src/lib/pass32.test.ts`: Aligned existing assertions with `.arena-page-shell`, `max-[520px]:pb-[86px]`, and desktop-only Notifications in Avatar menu.

### Exact Verification Outputs (Pass 37)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **252 pass, 0 fail** across 35 files in `9.55s` (all 246 prior tests + 6 new tests in `src/lib/pass37.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile verified below.
- **Unresolved Items**: None.

---

## 23. Pass 38 Update — Borderless Are.na Canvas, Underlined Filter Rails & Profile Channel Strips

### Files Created / Modified
- **Created**:
  - `src/components/ArenaFilterRail.tsx`: Reusable responsive Are.na filter rail rendering underlined muted headers with a `1px` vertical left hairline (`border-l border-arena-border pl-2.5`) and `5px` active dot (`bg-arena-fg`) on desktop (`min-[521px]`), and flat borderless `bg-arena-surface` (`h-[36px] px-3.5`) pills with a `14px` `CheckCircle2` active indicator on mobile (`max-[520px]`), supporting `responsive`, `desktop`, and `mobile` variants plus optional link items and tabular counts.
  - `src/lib/pass38.test.ts`: 5 `node:test` regression suites verifying CSS primitive separation (`.arena-block-cell`, `.arena-block-stage`, `.arena-block-frame`), borderless media/link/attachment rendering and caption simplification across `BlockCard`, `HomeWorkspace`, and `OfflineVaultWorkspace`, `ArenaFilterRail` desktop/mobile markup, chrome divider removal, and Profile single-row horizontal channel strips.
- **Modified**:
  - `src/app/globals.css`: Removed unconditional `border` and `background-color` from `.arena-block-cell` (preserving `aspect-ratio: 1 / 1; content-visibility: auto; contain-intrinsic-size: auto 280px;`) and added borderless `.arena-block-stage` and `1px`-bordered `.arena-block-frame` primitives.
  - `src/components/BlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`: Applied `.arena-block-frame` strictly to `Channel`, `Text`, and thumbnail-less `Link`/`Attachment` blocks and `.arena-block-stage` to `Image`, `Media`, and thumbnail-bearing `Link`/`Attachment` blocks; stripped `bg-arena-surface` image mats, `border-t` link footer bars, full-tile media scrims, and 40px play circles in favor of edge-clean `object-contain` media with compact bottom-right dark type chips (`ExternalLink`, `PDF`/extension, `Play`) and centered muted captions (plus a quiet secondary centered line strictly for `archived_local_only` or `conflict` states). Removed inner borders on Offline Vault channel preview thumbnails.
  - `src/components/HomeWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/ChannelHeader.tsx`, `src/components/OfflineVaultWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`: Removed Home animated breadcrumb underlines and full-bleed `h-px` divider, Discovery `border-l-2` and mobile `border-t` divider, ChannelHeader `border-b` divider and boxed `View`/`Sort` controls, OfflineVault `rounded-xl` tab box, boxed search input, and `h-px` divider, and Profile `border-b` divider and 4 boxed filter controls—replacing all workspace filters with underlined `ArenaFilterRail` columns (including Profile's `Info`, `View`, `Order`, `Visibility`, and `Origin` columns).
  - `src/components/ProfileWorkspace.tsx`: Converted Profile Channels from a 3-column boxed grid to Are.na's full-width vertical stack (`flex flex-col gap-6`) of `1px` visibility-bordered single-row horizontal strips (`min-[769px]:grid-cols-4`: centered metadata in left 1/4 with `formatRelativeTime` + 3-block `.slice(0, 3)` borderless media / `1px`-bordered text / pure-canvas empty slots in right 3/4, with zero `·` placeholder dots) and aligned the loading skeleton to match.

### Exact Verification Outputs (Pass 38)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **257 pass, 0 fail** across 36 files in `9.05s` (all 252 prior tests + 5 new tests in `src/lib/pass38.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 24. Pass 39 Update — Ultra-Refined Whisper-Subtle 3D iOS Liquid Glass

### Files Created / Modified
- **Created**:
  - `src/lib/pass39.test.ts`: 5 `node:test` regression suites verifying semantic modal/hover/danger/radius tokens, recalibrated 4-theme whisper-subtle 3D glass tokens (`light`, `dark`, `dawn`, `dusk`), flush `.arena-liquid-glass-bar` (zero sheen, zero top rim, `contain: style`), floating `.arena-liquid-glass-pill` with `@media (prefers-reduced-transparency: reduce)` solid degradation, `LiquidGlassSurface` `pill` mapping and passive purity, `EditToggleModal` softened dividers and transparent sticky footer, `BlockLightbox` modal glass rail + pure-canvas media stage split, `TopBar` subtle mobile popovers above the pill dock, and strict Canvas vs Chrome glass separation.
- **Modified**:
  - `src/app/globals.css`: Recalibrated `--arena-glass-*` and `--arena-scrim` across all 4 themes (`light`, `dark`, `dawn`, `dusk`) with translucent fills (`0.52–0.80`), hairline borders (`0.07–0.09`), calibrated `0.5px` top/bottom specular catchlights, `1px 2px` subtle inner bevels, ~40% lighter ambient shadows, lower diagonal sheen peak opacities (`0.14` light/dawn, `0.035` dark/dusk), and smooth single-pass blur/saturation filters (`20px / 22px / 24px`, zero `brightness()`); removed diagonal sheen and top rim from flush `.arena-liquid-glass-bar` (preserving `isolation: isolate; contain: style;`); added `.arena-liquid-glass-pill` (`--arena-glass-pill-bg`, `--arena-glass-bar-filter`, `--arena-glass-pill-shadow`, `isolation: isolate; contain: style;`) and registered `.arena-liquid-glass-pill` inside `@media (prefers-reduced-transparency: reduce)`.
  - `src/components/LiquidGlassSurface.tsx`: Mapped `pill: "arena-liquid-glass-pill"` and included `"arena-liquid-glass-pill"` in `hasExplicitGlassClass`.
  - `src/components/EditToggleModal.tsx`: Softened internal header, section, danger-zone, and footer dividers to `border-[var(--arena-glass-border)]` and switched the sticky footer background from `bg-[var(--arena-surface)]/55` to `bg-transparent`.
  - `src/components/BlockLightbox.tsx`: Removed solid `bg-arena-bg` occlusion from the modal outer wrapper, mobile modal nav strip, and modal metadata `<aside>` rail (`bg-transparent` in modal mode) while keeping solid `bg-arena-bg` on the media stage and standalone `mode === "page"` view.
  - `src/lib/pass27.test.ts` & `src/lib/pass33.test.ts`: Aligned prior single-pass filter assertions to the Pass 39 calibrated `blur(20px / 22px / 24px) saturate(...)` values while preserving zero `brightness()` and containment checks.

### Exact Verification Outputs (Pass 39)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **262 pass, 0 fail** across 37 files in `8.93s` (all 257 prior tests + 5 new tests in `src/lib/pass39.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 25. Pass 40 Update — Section-Switched Settings Hub & Global Zero-Pagination Lockdown

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/pass40.test.ts`: 4 `node:test` regression suites verifying `SettingsNavIconName` icon mappings across all 7 sections and `settingsPanelVariants` export, single-panel section-switched `SettingsWorkspace` rendering (zero `IntersectionObserver` / `scrollIntoView`, `?section=`/`?tab=`/`#hash` + `hashchange`/`popstate`/`replaceState` sync, leading `16px` Lucide icons + right chevrons, and mobile `<= 900px` `list` → `detail` flow), `InfiniteScrollSentinel` + `useInfiniteScrollBatch` migration across `FollowingWorkspace`, `GroupsWorkspace`, `GroupDetailWorkspace`, and `ArenaHubWorkspace`, and complete removal of `PaginationBar` across `src/components/`.
- **Modified**:
  - `src/components/settings/settings-types.ts`: Added `SettingsNavIconName` (`User`, `Palette`, `Link2`, `RefreshCw`, `HardDrive`, `Compass`, `SlidersHorizontal`) and `icon` property to `SettingsNavItem` across all 4 `SETTINGS_NAV_GROUPS` and 7 `SETTINGS_SECTION_IDS`.
  - `src/lib/motion.ts`: Exported `settingsPanelVariants` (`hidden: { opacity: 0, y: 4 }`, `visible: { opacity: 1, y: 0, transition: { duration: 0.14, ease: [0.16, 1, 0.3, 1] } }`, `exit: { opacity: 0, y: -2, transition: { duration: 0.1 } }`).
  - `src/components/SettingsWorkspace.tsx`: Replaced stacked 7-section scroll column and `IntersectionObserver` scroll-spy with single-panel `switch (activeSection)` rendering inside `<AnimatePresence mode="wait" initial={false}>` and `<motion.section key={activeSection} id={activeSection} role="tabpanel" variants={settingsPanelVariants} ...>`; added synchronous initial resolution from `?section=`, `?tab=profile|appearance`, and `window.location.hash` plus `hashchange`/`popstate` listeners and `window.history.replaceState(null, "", \`/settings#${id}\`)` sync; upgraded desktop rail to `[16px icon] [label] ... [16px chevron]` with `gray2` active highlight and hairline dividers; implemented mobile (`<= 900px`) `list` → `detail` navigation with a compact `← Settings / {activeItem.label}` back bar.
  - `src/components/FollowingWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`: Migrated all 4 remaining paginated workspaces off `<PaginationBar>` onto `useInfiniteScrollBatch` + `<InfiniteScrollSentinel>` with deduplicated remote page chaining and `AbortController` cleanup.
  - `src/lib/pass31.test.ts`: Updated Settings Hub regression assertions (`lines 50–70`) to verify single-panel section switching across all 7 `SETTINGS_SECTION_IDS` with zero `IntersectionObserver`.
- **Deleted**:
  - `src/components/PaginationBar.tsx`: Retired globally after confirming zero remaining imports across `src/`.
  - `public/assets/aistudio/pass_40_section_switched_settings_and_global_infinite_scroll_8e811566.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 40)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **266 pass, 0 fail** across 38 files in `8.94s` (all 262 prior tests + 4 new tests in `src/lib/pass40.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 26. Pass 41 Update — Pull-Only GHCR Docker Setup & Hardened Auto-Publish Pipeline

### Files Created / Modified / Deleted
- **Created**:
  - `docker/docker-compose.build.yml`: Opt-in local Docker build Compose override (`context: D:/Jellyserve/loc.al/src`, `dockerfile: docker/Dockerfile`, `NODE_BUILD_HEAP_MB`, `image: "${LOC_AL_IMAGE:-loc.al:latest}"`), 100% pure ASCII with zero BOM.
- **Modified**:
  - `docker/docker-compose.snippet.yml`: Removed the inline `build:` block under `services.loc-al`, switched `image:` default to `"${LOC_AL_IMAGE:-ghcr.io/geneyuus/loc.al:latest}"`, updated header comments to document pull-only GHCR default and `docker/docker-compose.build.yml` opt-in override, and preserved all 3 `dev.quenary.tugtainer.protected: "true"` labels and forward-slash Windows bind mounts.
  - `docker/.env.example` & `.env.example`: Replaced the non-ASCII em-dash on `docker/.env.example:1` with ASCII `-` and set `LOC_AL_IMAGE` default to `ghcr.io/geneyuus/loc.al:latest`.
  - `docker/install-jellyserve.ps1`: Switched to pull-only GHCR default (no local git clone or Dockerfile required unless `-BuildLocal` is passed), kept `-PullImage` as a backward-compatible no-op, injected pull-only `loc-al` service, added warning if an existing `docker-compose.yml` contains legacy `build:` or `loc.al:latest` (or `.env` pins `loc.al:latest`), ran `docker compose pull loc-al` (with GHCR visibility/`docker login ghcr.io` tip on failure) + `up -d --no-build`, and layered `docker\docker-compose.build.yml` under `-BuildLocal`.
  - `docker/update-jellyserve.ps1`: Switched to pull-only GHCR default (no local `.git` required unless `-BuildLocal` is passed), kept `-PullImage` as a backward-compatible no-op, validated Compose, warned if `.env` pins `LOC_AL_IMAGE=loc.al:latest`, executed `docker compose -f $ComposePath up -d --pull always --no-build --force-recreate --no-deps loc-al`, printed deployed image tag and OCI revision (`$info.Config.Labels.'org.opencontainers.image.revision'`) via PowerShell 5.1-safe `($raw -join "`n") | ConvertFrom-Json`, and gated local git pull + `docker-compose.build.yml` rebuild behind `-BuildLocal`.
  - `.github/workflows/docker-publish.yml`: Added `pull_request: branches: [main]` dry-run trigger, branch-safe `concurrency.cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}`, pre-build `verify` job (`actions/setup-node@v6`, Node 22, `npm ci`, `node --test src/lib/docker-ci.test.ts`) wired via `needs: verify`, preserved Docker Hub logout -> Buildx (`mirror.gcr.io`) -> conditional GHCR login ordering, set `type=sha,prefix=sha-,format=short` and `org.opencontainers.image.source` metadata label, configured `push: ${{ github.event_name != 'pull_request' }}`, `provenance: false`, `sbom: false`, scoped GHA cache (`scope=loc-al-amd64`), and added post-push `docker buildx imagetools inspect` verification on `sha-${GITHUB_SHA::7}` and `:latest`.
  - `docker/Dockerfile`: Added `LABEL org.opencontainers.image.source="https://github.com/GeneYuus/loc.al"` to the `runner` stage.
  - `.dockerignore`: Appended `HANDOFF.md`, `DEPLOY_JELLYSERVE.md`, `tsconfig.tsbuildinfo`, `bun.lock`, and `.github`.
  - `DEPLOY_JELLYSERVE.md`: Promoted zero-build GHCR pull to Option 1 (default) and `-BuildLocal` local build to Option 2.
  - `src/lib/docker-ci.test.ts` & `src/lib/pass22.test.ts`: Added `docker/docker-compose.build.yml` and `docker/.env.example` to pure-ASCII / zero-BOM checks, added full Pass 41 regression suite locking down pull-only defaults, `-BuildLocal` gating, OCI labels, `.dockerignore`, and hardened workflow directives, and updated Pass 22 assertions to check `D:/Jellyserve/loc.al/src` in `docker/docker-compose.build.yml` and `ghcr.io/geneyuus/loc.al:latest` in `docker/docker-compose.snippet.yml`.
- **Deleted**:
  - `public/assets/aistudio/pass_41_pull_only_ghcr_docker_and_ci_pipeline_3cea3d98.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 41)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Node CI Smoke (`node --test src/lib/docker-ci.test.ts`)**: Exit code `0` (5/5 pass).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **267 pass, 0 fail** across 38 files in `8.89s` (all 266 prior tests + new Pass 41 suite in `src/lib/docker-ci.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 27. Pass 42 Update — Immediate Are.na Write-Through Sync & Subtle Sync Confirmation Toast

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/sync-toast.ts`: Client-only pub/sub event bus (`emitArenaSyncToast`, `subscribeArenaSyncToast`, `resetArenaSyncToastBus`) ignoring empty payloads and deduplicating rapid identical sync toasts within `400ms`.
  - `src/components/SyncToastProvider.tsx`: Whisper-subtle `.arena-liquid-glass-pill` toast mounted once in `AppChrome.tsx` at `z-[76]` (`role="status" aria-live="polite"`, desktop bottom-right / mobile top-center above dock clearance, max 2 stacked pills, `2.6s` auto-dismiss / `4.2s` for errors, `prefers-reduced-motion` safe GPU `opacity`/`y` transitions, and `"Saved locally"` gated strictly to authenticated Are.na `write`-scoped users).
  - `src/lib/pass42.test.ts`: 4 `node:test` suites verifying owned channel `bidirectional` defaults/upgrades (preserving `"none"` opt-outs and external `"pull_mirror"`), PAT/OAuth channel upgrades on `write` scope, immediate 8s interactive write-through helpers + fallback across connect/disconnect/bridge/block/channel routes and worker `preSyncedConnections`, deduplicated toast event bus, and `SyncToastProvider` mounting + caller wiring.
- **Modified**:
  - `src/lib/types.ts`: Added shared `ArenaSyncFeedback` interface (`status`, `action`, `channelTitle?`, `reason?`).
  - `src/lib/sync-engine.ts`: Added `INTERACTIVE_WRITE_THROUGH_TIMEOUT_MS = 8_000`, `resolveOwnedChannelBridgeSyncMode`, and `upgradeOwnedPullMirrorChannelsToBidirectional`; updated `runUserPullSync` to default newly pulled owned channels to `"bidirectional"` and upgrade existing owned `"pull_mirror"` channels when `write` scope is active (preserving `"none"` opt-outs and external `"pull_mirror"` channels); added interactive write-through helpers (`writeThroughConnectToArena`, `writeThroughBridgeConnectToArena`, `writeThroughDisconnectFromArena`, `writeThroughCreateBlockToArena`, `writeThroughUpdateBlockToArena`, `writeThroughUpdateChannelToArena`).
  - `src/app/api/auth/arena/pat/route.ts` & `src/app/api/auth/arena/callback/route.ts`: Automatically upgrade existing owned `pull_mirror` Are.na channels to `bidirectional` when saving a verified `write`-scoped token.
  - `src/app/api/connections/route.ts`: Wired immediate write-through connect (`POST`) and disconnect (`DELETE`, calling `client.connections.delete` with idempotent 404 handling) gated to owned channels, returning `arenaSync` feedback.
  - `src/app/api/bridge/connect/route.ts`, `src/lib/queue.ts`, & `src/worker/index.ts`: Wired immediate remote connection creation on owned bidirectional channels during `POST /api/bridge/connect`, forwarding `preSyncedConnections` to `bridge-block` so the worker marks those connections `"synced"` without redundant pushes.
  - `src/app/api/blocks/route.ts`, `src/app/api/blocks/[id]/route.ts`, & `src/app/api/channels/[slug]/route.ts`: Wired immediate interactive write-through for text/link/channel block creation and block/channel metadata edits (with clean background queue fallback for file uploads, unmirrored channels, or transient errors) and returned structured `arenaSync` feedback.
  - `src/components/AppChrome.tsx`: Mounted `<SyncToastProvider />` once in the root chrome shell.
  - `src/components/ConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/AddBlockCard.tsx`, `src/components/AddBlockModal.tsx`, `src/components/BlockLightbox.tsx`, `src/components/ChannelHeader.tsx`, & `src/components/ChannelWorkspace.tsx`: Wired `emitArenaSyncToast(data.arenaSync)` across all own-content mutation handlers.
- **Deleted**:
  - `public/assets/aistudio/pass_42_immediate_arena_sync_and_tiny_sync_toast_bf28e29b.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 42)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **271 pass, 0 fail** across 39 files in `10.19s` (all 267 prior tests + 4 new tests in `src/lib/pass42.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 28. Pass 43 Update — Fast, Reliable Channel Media Uploads (Toast Progress Bar, AVIF/HEIC Fix & Minimal Are.na Hover Actions)

### Commit Message
`feat(media): concurrent uploads with toast progress, avif/heic fix and minimal hover overlay`

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/upload-queue.ts`: Client-safe upload utilities exporting `CLIENT_MAX_UPLOAD_BYTES` (`50 MB`), `DEFAULT_UPLOAD_CONCURRENCY` (`3`), `ACCEPTED_UPLOAD_FILE_TYPES`, `validateUploadFile()`, `parseApiJsonSafe()` (gracefully handles non-JSON reverse-proxy `413`/`502`/`504` responses), `runBoundedQueue()` (bounded concurrency with per-item fault isolation), and `computeUploadProgress()` (with immediate `8%` initial floor clamped to `0–100`).
  - `src/components/UploadProgressToast.tsx`: Non-blocking floating `.arena-liquid-glass-pill` toast at `z-[77]` (`pointer-events-none` outer wrapper, mobile dock clearance `bottom-[calc(4.75rem+env(safe-area-inset-bottom))]`, `role="status"`, `aria-live="polite"`, crisp 1-line status + dismiss trigger + `h-[2px]` smooth hairline progress bar).
  - `src/components/BlockCardActionMenu.tsx`: Compact `.arena-liquid-glass-menu` top-right overflow dropdown (`Open source`, `Pin block`/`Unpin block`, `Disconnect`) with outside-click and `Escape` dismissal, keeping `BlockCard.tsx` 100% pure canvas.
  - `src/lib/pass43.test.ts`: 4 `node:test` suites verifying ISO BMFF brand classification (AVIF, HEIC/HEIF, M4A, MOV, MP4) + WebM/WAV/OGG/FLAC magic bytes + `MAX_UPLOAD_MB` resolution, EXIF orientation-6 JPEG dimension swap + WebP thumbnail generation, bounded queue concurrency cap of `3` + partial failure isolation + progress clamping + file validation + non-JSON `413` parsing, and source invariants across `POST /api/blocks`, `ChannelWorkspace.tsx`, `UploadProgressToast.tsx`, `BlockCard.tsx`, and `BlockCardActionMenu.tsx`.
- **Modified**:
  - `src/lib/storage.ts`: Expanded `AllowedMimeType` (`image/avif`, `image/heic`, `video/webm`, `video/quicktime`, `audio/mp4`, `audio/wav`, `audio/ogg`, `audio/flac`), exported `detectIsoBmffType()`, `resolveMaxUploadBytes()`, and `MAX_UPLOAD_BYTES`, added WebM/WAV/OGG/FLAC magic-byte detection, and optimized `storeMediaBuffer()` to a single Sharp instance with EXIF orientation `5–8` dimension swapping and `webp({ quality: 80, effort: 3 })` thumbnailing.
  - `src/app/api/blocks/route.ts`: Added pre-buffer empty-file (`400`) and `MAX_UPLOAD_BYTES` (`413`) upload guards, and called `invalidateMediaAuthCache()` on both `localFilePath` and `thumbFilePath` after persistence.
  - `src/app/api/media/[...key]/route.ts`: Added `MIME_BY_EXT` entries for `.avif`, `.heic`, `.webm`, `.mov`, `.m4a`, `.wav`, `.ogg`, and `.flac`.
  - `src/components/ChannelWorkspace.tsx`: Added `dragDepthRef` (`0 ↔ 1` entry/leave tracking with zero `setIsFileDragging(true)` in `handleCanvasDragOver`) plus `window` `drop`/`dragend`/`blur` cleanup, unified concurrent file uploads with immediate `UploadProgressToast` feedback, deduplicated `handleBlockAdded`, coalesced route-cache invalidation + Pass 42 `emitArenaSyncToast` once per batch, delegated `AddBlockCard` uploads via `onUploadFiles`, and passed `connectedAt={conn.connectedAt}` to `BlockCard`.
  - `src/components/AddBlockCard.tsx`: Added `onUploadFiles` delegation to `ChannelWorkspace` (eliminating duplicate serial loops and stuck-veil `stopPropagation` drag-over conflicts), upgraded fallback uploads to `runBoundedQueue` + `parseApiJsonSafe` + `validateUploadFile`, and expanded `<input type="file" accept="...">`.
  - `src/components/AddBlockModal.tsx`: Upgraded multi-file submission to `validateUploadFile`, `runBoundedQueue(..., 3, ...)`, and `parseApiJsonSafe`, removing succeeded files from `queuedFiles` on partial failure so only failed files remain ready to retry, and expanded `<input type="file" accept="...">`.
  - `src/components/BlockCard.tsx` & `src/app/globals.css`: Replaced boxed top hover action strip with full-tile dark gradient scrim (`inset-0 z-20`), borderless top-left `GripVertical` (only when `draggable`), borderless top-right `MoreHorizontal` overflow trigger, bottom-center borderless `Connect →` + `Added by {author}` + relative timestamp (`connectedAt || block.createdAt`), and added `.arena-liquid-glass-menu` utility with reduced-motion/transparency fallbacks.
  - `src/lib/pass37.test.ts`: Updated `BlockCard` hover overlay regex to `pointer-events-none absolute inset-0 z-20`.
  - `.env.example`: Documented optional `MAX_UPLOAD_MB="50"`.
- **Deleted**:
  - `public/assets/aistudio/pass_43_fast_reliable_channel_media_uploads_d8157bbe.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 43)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **275 pass, 0 fail** across 40 files (all 271 prior tests + 4 new tests in `src/lib/pass43.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 29. Pass 44 Update — 10k+ Mirrored Channel Deletion, Are.na Deadlock Retry & Instant Cross-Modal Indexing

### Commit Message
`fix(sync): fast 10k+ mirror deletion, arena connection deadlock retries and live cross-modal indexing`

### Files Created / Modified
- **Created**:
  - `src/lib/media-reclaim.ts`: Worker-safe media reclamation helpers (`INLINE_MEDIA_RECLAIM_LIMIT = 100`, `RECLAIM_QUERY_CHUNK_SIZE = 1000`, `chunkItems()`, `normalizeMediaRelPath()`, `findReferencedMediaPathsInDb()` using 3 parallel indexed `inArray` queries instead of unindexed `or()`, and `reclaimMediaPathsWithDbRecheck()` for race-safe background unlinking).
  - `src/lib/arena-deadlock-retry.ts`: Worker-safe PostgreSQL / Are.na deadlock protection (`isTransientDeadlockError()` detecting `PG::TRDeadlockDetected`, `40P01`, `40001`, and ShareLock contention; `withPerKeyMutex()` FIFO per-channel write serialization; `withArenaConnectionRetry()` with jittered exponential backoff; `sanitizeWriteThroughErrorReason()` stripping raw SQL/Rails traces from UI toasts).
  - `src/lib/vault-events.ts`: Unified client-side Vault Mutation Event Bus (`emitVaultMutation()`, `subscribeVaultMutation()`, `applyVaultMutationCacheInvalidation()`) combining synchronous `route-cache.ts` + `block-cache.ts` invalidation, same-tab `CustomEvent`, and cross-tab `BroadcastChannel`.
  - `src/lib/pass44.test.ts`: 6 `node:test` suites verifying deadlock detection + trace sanitization, per-channel mutex ordering + jittered retries + fast-fail on non-deadlock errors, bounded concurrent disk reclamation, 12,500+ item chunking, vault event cache invalidation (preserving Pass 19 preview fallback semantics), and static schema/worker/API/modal invariants.
- **Modified**:
  - `src/db/schema.ts` & `src/db/migrate.ts`: Added `dismissed_followed_channels (user_id, arena_channel_id, dismissed_at)` table + user index, `users_avatar_path_idx`, and `prune_audit_log_channel_id_idx`.
  - `src/lib/storage.ts`: Upgraded `reclaimUnreferencedMediaFiles()` to bounded worker-pool concurrency (`16` workers) while preserving `MEDIA_ROOT` confinement.
  - `src/lib/types.ts`, `src/lib/queue.ts`, `src/worker/index.ts`: Added `"reclaim-media"` BullMQ background job type, `cancelQueuedSyncChannelJobs()`, and `enqueueReclaimMedia()` with worker handler invoking `reclaimMediaPathsWithDbRecheck()`.
  - `src/app/api/sync/followed/[id]/route.ts`: Records dismissal in `dismissed_followed_channels`, cancels queued `sync-channel` jobs, runs chunked `<=1000` atomic DB deletions using split indexed reference checks, and offloads disk cleanup for `>100` files to BullMQ `"reclaim-media"` (with `setImmediate` fallback when Redis is unavailable).
  - `src/app/api/channels/[slug]/route.ts`: Chunked `inArray` queries (`<=1000`) so channels with 10,000+ blocks never overflow PostgreSQL bind parameter limits.
  - `src/lib/demo-store.ts`: Added `dismissedFollowedArenaChannelIds` persistence on mirror removal, cleared on manual re-mirror, plus `isDemoFollowedChannelDismissed()`.
  - `src/lib/sync-engine.ts` & `src/lib/arena-bridge-core.ts`: Skipped dismissed followed external channels in Autopilot `runUserPullSync()`, cleared dismissal when manually re-mirrored in `syncArenaChannel()`, added mid-sync channel-existence guards in pagination loops, wrapped all Are.na connection create/delete/move calls in `withArenaConnectionRetry()` with sorted per-channel lock ordering on multi-channel connects, and wired `sanitizeWriteThroughErrorReason()` into `formatWriteThroughReason()`.
  - `src/app/api/connections/route.ts`: Made `POST /api/connections` idempotent under concurrent races via `.onConflictDoNothing()` + fallback lookup and local deadlock retry.
  - `src/lib/block-cache.ts`: Added optional `{ clearPreview?: boolean }` to `invalidateCachedBlockDetail()`, plus `invalidateCachedBlockPreview()`, `clearCachedBlockDetails()`, and `clearBlockCache()`.
  - `next.config.ts`: Added `Cache-Control: no-store, max-age=0` headers on live local JSON API endpoints (`/api/{channels,blocks,feed,search,sync,connections,users}`).
  - View modals & workspaces wired to `@/lib/vault-events`: `VaultOverlayProvider.tsx`, `LightboxNavProvider.tsx`, `BlockLightbox.tsx`, `TopBar.tsx`, `ConnectPopover.tsx`, `BridgeConnectPopover.tsx`, `AddBlockModal.tsx`, `NewChannelModal.tsx`, `ChannelHeader.tsx`, `ChannelWorkspace.tsx`, `SettingsWorkspace.tsx`, `settings/AutopilotChannelsSection.tsx`, `HomeWorkspace.tsx`, `ProfileWorkspace.tsx`, `OfflineVaultWorkspace.tsx`, `SearchWorkspace.tsx`, `FollowingWorkspace.tsx`.

### Exact Verification Outputs (Pass 44)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **281 pass, 0 fail** across 41 files in `9.11s` (all 275 prior tests + 6 new tests in `src/lib/pass44.test.ts`, including `docker-ci.test.ts` ESM/CJS Node 22 smoke gate).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 30. Pass 45 Update — Stationary Opacity-Only Motion, Glass Restraint & Specular FX Library

### Commit Message
`feat(ui): stationary opacity motion, glass restraint and specular fx library`

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/specular-fx.ts`: Pure React-free optical Specular FX core exporting `supportsPointerSpecular()`, `computeSpecularCoords()` (clamped `[0, 100]%` with 2-decimal rounding and zero-size/NaN safety), `clearSpecularStyles()`, and `attachSpecularSheen()` (rAF-throttled passive `pointerenter`/`pointermove`/`pointerleave`/`pointercancel` controller caching `getBoundingClientRect()` on enter and writing `--spec-x`, `--spec-y`, `--spec-active` directly with 0 React re-renders and 0 idle loops).
  - `src/hooks/use-specular-sheen.ts`: Thin `"use client"` hook wrapper (`useSpecularSheen(ref, enabled)`) keeping `src/lib/specular-fx.ts` safely importable under `--conditions=react-server`.
  - `src/lib/pass45.test.ts`: 5 `node:test` suites verifying runtime opacity-only purity across all exported `*Variants` in `src/lib/motion.ts` (zero `x`/`y`/`scale`/`rotate`/spring keys, `duration <= 0.16s`), repo-wide static cleanliness across `src/components/**` (zero springs, zero spatial hovers, zero `mode="wait"`, zero `animate-pulse`/`animate-bounce`, zero `transition-all`/`transition-[width]`, zero ad-hoc `backdrop-blur-*`, reduced-motion pairing on every `animate-spin`), two-tier matte vs. frosted glass restraint and opt-in `specularSheen` placement, `specular-fx.ts` unit tests, and 4-theme Specular FX CSS / Fresnel rim / reduced-motion & reduced-transparency fallbacks.
- **Modified**:
  - `src/lib/motion.ts` & `src/components/MotionShell.tsx`: Replaced all spring physics (`IOS_SPRING_*`, `drawerLeftVariants`, `lightboxSlideVariants`) with stationary opacity-only micro-fades (`FADE_EASE = [0.2, 0, 0, 1]`, `FADE_INSTANT = 0.08s`, `FADE_FAST = 0.11s`, `FADE_SURFACE = 0.14s`, `FADE_EXIT = 0.10s`, `lightboxCrossfadeVariants`, `settingsPanelVariants`, and stationary modal/popover/toast/backdrop variants); wired `<MotionConfig reducedMotion="user" transition={FADE_FAST}>`.
  - `src/app/globals.css`: Replaced heavy multi-bevel glass tokens (`--arena-blur-1`, `--arena-glass-veil`, `--arena-glass-bevel-top`, `--arena-glass-bar-*`, `--arena-glass-sheen`, `.arena-liquid-glass-veil`, `.arena-liquid-glass-bar`, `.arena-liquid-glass-menu`) across all 4 themes (`light`, `dark`, `dawn`, `dusk`) with restrained monochrome `--spec-*` tokens (`blur(14px)`/`blur(18px)`, `saturate(110–115%)`, tight editorial contact shadows); added `@layer components` `.arena-spec-surface` (`will-change: opacity` only), `.arena-spec-surface::before` 1px directional monochrome Fresnel rim (`mask-composite: exclude` / `-webkit-mask-composite: xor`), opt-in `[data-spec-reactive="true"]::after` radial pointer sheen, `.arena-spec-popover`/`.arena-spec-modal`/`.arena-spec-pill`; expanded `@media (prefers-reduced-motion: reduce)` (`0.01ms` CSS cap, `will-change: auto`, sheen disabled) and `@media (prefers-reduced-transparency: reduce)` (matte `var(--arena-bg)` fallback with `::before`/`::after` hidden).
  - `src/components/LiquidGlassSurface.tsx`: Narrowed `variant` to `"popover" | "modal" | "pill"` (retired `"bar"` & `as="header"`), mapped classes to `.arena-spec-surface` + `.arena-spec-popover`|`.arena-spec-modal`|`.arena-spec-pill`, and wired opt-in `specularSheen?: boolean` via `useSpecularSheen`.
  - `src/components/TopBar.tsx`, `src/components/BlockLightbox.tsx`, `src/components/ConnectPopover.tsx`, `src/components/DesignSystemSpecimen.tsx`, `src/components/PresentationMode.tsx`: Converted Desktop TopBar `<header>`, `BlockLightbox` outer shell/rail, inline Lightbox `ConnectPopover` (`surface="matte"`), and `DesignSystemSpecimen` header to Tier 0 pure Are.na matte (`bg-arena-bg`); switched Lightbox block stepping to non-blocking 80ms `lightboxCrossfadeVariants` (zero `mode="wait"`, zero `slideDirection`); upgraded `PresentationMode` caption overlay to Tier 1 `arena-spec-surface arena-spec-popover`; replaced mobile `+` `rotate-45` with stationary `<X />`/`<Plus />` swap; enabled `specularSheen` on floating mobile dock pill and ephemeral modals (`NewChannelModal`, `AddBlockModal`, `GuestAuthPromptModal`, `EditToggleModal`, `ArenaConnectModal`, `VaultOverlayProvider`, `AutoPruneQuotaSection`) while keeping popovers and toasts static-rim only.
  - `src/components/LightboxNavProvider.tsx`, `src/components/SettingsWorkspace.tsx`, `src/components/BlockCardActionMenu.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/SyncToastProvider.tsx`, `src/components/UploadProgressToast.tsx`, `src/components/DiscoveryCacheSettingsPanel.tsx`, `src/components/settings/AutoPruneQuotaSection.tsx`, `src/components/settings/AppearanceSplashSection.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/QuietInfoPopover.tsx`, and spinner surfaces (`ArenaConnectModal.tsx`, `settings/ArenaConnectionSection.tsx`, `FollowingWorkspace.tsx`, `GroupsWorkspace.tsx`, `ArenaHubWorkspace.tsx`, `NotificationsWorkspace.tsx`, `OfflineVaultWorkspace.tsx`): Wrapped `BlockLightbox`, `BlockCardActionMenu`, and `BridgeConnectPopover` in `<AnimatePresence>`; removed `mode="wait"` from `SettingsWorkspace`; converted switches to stationary toggles and progress meters to GPU `scaleX()`; removed `animate-pulse` skeletons and `group-hover:translate-x-0.5`; paired every `animate-spin` with `motion-reduce:animate-none`.
  - `package.json`: Removed unused `tw-animate-css` devDependency.
  - Legacy test alignment: Updated `src/lib/pass24.test.ts`, `src/lib/pass27.test.ts`, `src/lib/pass32.test.ts`, `src/lib/pass33.test.ts`, `src/lib/pass35.test.ts`, `src/lib/pass36.test.ts`, `src/lib/pass39.test.ts`, `src/lib/pass40.test.ts`, `src/lib/pass42.test.ts`, and `src/lib/pass43.test.ts` to reflect stationary opacity-only motion and Specular FX primitives without removing any prior test suites.
- **Deleted**:
  - `src/lib/liquid-glass-engine.ts`: Superseded by `src/lib/specular-fx.ts`.
  - `public/assets/aistudio/Pass_45_Stationary_Fade_Motion_And_Specular_Fx_Library_d85cd527.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 45)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **285 pass, 0 fail** across 42 files in `9.34s` (all prior tests + 5 new tests in `src/lib/pass45.test.ts`, including `docker-ci.test.ts` ESM/CJS Node 22 smoke gate).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `NODE_ENV=production npm run build`)**: Exit code `0` (`Compiled successfully`, `24/24` static pages generated).
- **Unresolved Items**: None.

---

## 31. Pass 46 Update — Are.na Visual Parity, Unified Toast Stack, Popover Portals & Mobile Polish

### Commit Message
`fix(ui): unified toast stack, clamped popover portals and arena parity polish`

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/upload-toast.ts`: Client-side global upload progress toast pub/sub store (`getUploadToastState`, `publishUploadToast`, `dismissUploadToast`, `scheduleUploadToastDismiss`, `cancelUploadToastDismiss`, `subscribeUploadToast`) so both channel drag-drop/card uploads and `AddBlockModal` multi-file uploads share a single unified global status pill.
  - `src/lib/popover-position.ts`: Pure React-free `computeClampedPopoverPosition()` helper calculating viewport-clamped `top`, `left`, `placement`, and `maxWidth` with automatic upward flipping near bottom edges and mobile viewport clamping.
  - `src/hooks/use-clamped-popover-position.ts`: Thin `"use client"` positioning hook syncing portaled popovers via `useLayoutEffect`, `ResizeObserver`, window `resize`, and capture-phase `scroll`.
  - `src/components/BlockHoverOverlay.tsx`: Shared minimal borderless Are.na hover scrim (`GripVertical` top-left only when draggable, top-right `MoreHorizontal` or `ExternalLink`, bottom-center borderless `Connect →` + `Added by` + relative time) with `pointer-events-none`/`pointer-events-auto` gating while hidden and `e.stopPropagation()` keyboard guard.
  - `src/lib/pass46.test.ts`: 4 `node:test` suites verifying `computeClampedPopoverPosition` edge clamping/flipping/mobile width clamping, `upload-toast.ts` pub/sub + unified toast stack ordering & theme tokens in `AppChrome`/`SyncToastProvider`, portaled popover/keyboard/touch/fallback/z-index/safe-area/checkbox invariants, and Are.na visual parity across `HomeWorkspace`, `ArenaHubWorkspace`, `AddBlockCard`, `FollowingWorkspace`, `SearchWorkspace`, `ConnectPopover`, `BridgeConnectPopover`, `AddBlockModal`, `NewChannelModal`, and `BlockLightbox`.
- **Modified**:
  - `src/components/AppChrome.tsx`, `src/components/UploadProgressToast.tsx`, `src/components/SyncToastProvider.tsx`: Mounted a single shared non-colliding `data-toast-stack="true"` container (`z-[77]`, desktop bottom-right / mobile top-center below `safe-area-inset-top`) ordering `<UploadProgressToast embedded />` above `<SyncToastProvider embedded />`; migrated `UploadProgressToast` to `useSyncExternalStore`; replaced undefined `var(--arena-muted)` and hardcoded `emerald-*` classes in `SyncToastProvider` with Arena semantic tokens while keeping `rounded-full`.
  - `src/components/BlockCardActionMenu.tsx`, `src/components/ConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ChannelTableView.tsx`, `src/components/GroupDetailWorkspace.tsx`: Portaled floating popovers/menus to `document.body` (`fixed z-[55]`) with viewport-clamped coordinates and card-scoped `pointerdown` outside-click via `triggerRef` (preserving inline `surface="matte"` in `BlockLightbox`); aligned `BridgeConnectPopover` to `w-72` with left-aligned `h-3.5 w-3.5` checkboxes and `bg-transparent` glass rows.
  - `src/components/BlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/AddBlockModal.tsx`, `src/components/AddBlockCard.tsx`: Adopted shared `BlockHoverOverlay`, guarded card `onKeyDown` with `e.target !== e.currentTarget`, replaced boolean `imgFailed` with URL-keyed `failedUrl`, added `z-30` active card stacking, added quiet `···` touch overflow trigger beside captions under `@media (hover: none)` with `Connect…` inside `BlockCardActionMenu`, routed `ChannelWorkspace` and `AddBlockModal` uploads through `@/lib/upload-toast`, changed `AddBlockModal` footer to `bg-transparent`, added `border-arena-border` and centered caption on `AddBlockCard`, and removed `divide-arena-surface` / orphaned `pb-0.5` in `HomeWorkspace`.
  - `src/components/FollowingWorkspace.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/NewChannelModal.tsx`, `src/components/BlockLightbox.tsx`: Adopted `ArenaFilterRail` in `FollowingWorkspace` and `SearchWorkspace`; updated `SearchWorkspace` channel cards to matte `bg-arena-bg` with `VISIBILITY_BORDER`; upgraded `NewChannelModal` to a mobile bottom-sheet (`max-[520px]:items-end`, `max-[520px]:rounded-t-2xl`, `.arena-sheet-handle`) with `min-h-[44px]` touch targets; exposed comment delete buttons on touch devices (`max-[520px]:opacity-70`) in `BlockLightbox`.
  - `src/app/globals.css`, `src/components/SettingsWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`, `src/components/SetupWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`: Bumped mobile `.arena-page-shell` / `.arena-settings-shell` bottom clearance to `max(92px, calc(84px + env(safe-area-inset-bottom)))` and removed all static `max-[520px]:pb-[86px]` overrides; replaced all `accent-black` checkboxes with `accent-[var(--arena-fg)]`; upgraded near-invisible `--arena-gray-1` / `border-arena-surface` dividers to `var(--arena-border)` / `border-arena-border`.
  - Legacy test alignment: Updated `src/lib/pass32.test.ts`, `src/lib/pass37.test.ts`, `src/lib/pass42.test.ts`, and `src/lib/pass43.test.ts` to reflect portaled popovers, `BlockHoverOverlay`, `.arena-page-shell` safe-area clearance, and the unified `z-[77]` toast stack without removing any prior test suites.
- **Deleted**:
  - `public/assets/aistudio/Pass_46_Arena_Parity_Toast_Stack_And_Popover_Portals_b455537b.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 46)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **289 pass, 0 fail** across 43 files in `9.47s` (all 285 prior tests + 4 new tests in `src/lib/pass46.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 32. Pass 47 Update — Security Hardening, Runtime State Races & Upload/Event Bus Integrity

### Commit Message
`fix(security,state): close media privacy gaps, fix concurrent uploads and multiplex vault events`

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/pass47.test.ts`: 4 `node:test` suites verifying typed `QueueItemResult<R>` settlement in `runBoundedQueue` (no `as R` casts), ref-counted singleton `BroadcastChannel` multiplexing in `vault-events.ts` (5 simultaneous subscribers share 1 channel, single cache invalidation per cross-tab message, full close on final unsubscribe), fail-closed zero-reference policy in `media-access.ts` (allowing only explicit `isUserAvatar: true`), and static source invariants across all hardened API routes and client providers.
- **Modified**:
  - `src/app/api/connections/route.ts`: Restricted `POST /api/connections` `targetBlock` lookup with `and(eq(blocks.id, blockId), visibleBlockSql(owner.id))` so callers cannot connect another user's private block UUID into an open channel.
  - `src/app/api/blocks/[id]/route.ts`: Selected `localFilePath` and `thumbFilePath` before deleting a block row; after deletion, invalidated both paths in `invalidateMediaAuthCache()` and ran inline DB-rechecked disk cleanup via `reclaimMediaPathsWithDbRecheck()`.
  - `src/lib/media-access.ts` & `src/app/api/media/[...key]/route.ts`: Updated `evaluateMediaAccessPolicy()` to accept `{ isUserAvatar?: boolean }` and fail closed (`{ allowed: false, isPrivateOnly: true }`) when `references.length === 0`; updated `resolveProductionMediaAccess()` to check indexed `users.avatarPath` on zero block references and return HTTP `404` otherwise.
  - `src/app/api/sync/followed/[id]/route.ts`: Joined `users` on `channels.ownerId` in both `PATCH` and `DELETE`, enforcing caller `isLocalOwner || role === "admin"` and target synthetic mirror ownership (`isLocalOwner === false && passwordHash === null`).
  - `src/app/api/blocks/route.ts`: Returned `total` alongside `blocks` in `GET /api/blocks` (`count(*)::int` using identical visibility/filter `whereClause` in Postgres mode; `q ? filtered.length : demo.total` in demo mode).
  - `src/lib/upload-queue.ts`, `src/components/AddBlockCard.tsx`: Exported `QueueItemResult<R>` discriminated union (`{ ok: true; value: R } | { ok: false; error: unknown }`) from `runBoundedQueue()` and updated all callers to inspect settled results safely.
  - `src/components/ChannelWorkspace.tsx`: Replaced per-drop closure counters with `activeUploadRef` accumulating overlapping drops, cancelling pending dismiss timers via `cancelUploadToastDismiss()`, and emitting a single batched `emitVaultMutation({ kind: "block-created", ... })` and `emitArenaSyncToast()` when `inFlight` returns to `0`.
  - `src/components/AddBlockModal.tsx`: Added `lastAutoSelectSessionRef` keyed by `${open}:${pathname}:${defaultChannelId}` with render-time `vaultRevision` reset on close; recorded `succeededFileIds` and `createdEvents` immediately after `POST /api/blocks` succeeds; wrapped `connectExtraChannels()` with per-channel `res.ok` checks and isolated partial-connection warnings while clearing uploaded files from `queuedFiles`.
  - `src/lib/vault-events.ts`: Multiplexed all `subscribeVaultMutation()` listeners onto a single module-level ref-counted `BroadcastChannel` + `Set` running `applyVaultMutationCacheInvalidation()` once per incoming cross-tab message and closing cleanly when subscriber count drops to `0`.
  - `src/components/LightboxNavProvider.tsx`: Added `clearLightboxHistoryEntry()` to strip `#block=` and lightbox `history.state` on matching `block-deleted` events; added `state.kind === "discovery"` handling in `popstate` (restoring matching in-memory discovery items or closing cleanly and stripping stale hashes).
  - `src/components/VaultOverlayProvider.tsx`: Tracked live `preferences` via `preferencesRef` so failed `PATCH` rollbacks in `setShowLandingSplash()` revert only `showLandingSplash` without overwriting concurrent preference edits.
  - `src/lib/pass43.test.ts`: Aligned `runBoundedQueue` assertions to `{ ok: true, value }` / `{ ok: false, error }` without removing any prior test coverage.
- **Deleted**:
  - `public/assets/aistudio/Pass_47_Security_State_Races_And_Upload_Integrity_c8f76dbc.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 47)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **293 pass, 0 fail** across 44 files in `11.15s` (all 289 prior tests + 4 new tests in `src/lib/pass47.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 33. Pass 48 Update — 60/120fps Render Isolation, Streaming Sync I/O & Worker Queue Resilience

### Commit Message
`perf(core): render isolation, streaming sync io and split worker queues`

### Files Created / Modified / Deleted
- **Created**:
  - `src/lib/pass48.test.ts`: 5 `node:test` suites verifying streaming multi-chunk SHA-256 verification (>256 KB) and missing/0-byte rejection in `storage.ts`, per-attempt lock release before retry backoff sleep in `arena-deadlock-retry.ts`, bare + leading-slash path variant expansion in `media-reclaim.ts`, 15-second SHA-256-hashed session LRU caching and invalidation in `media-access.ts`, and static source invariants across render isolation, streaming sync I/O, split worker queues, composite DB indexes, and abort-safe media streaming.
- **Modified**:
  - `src/components/ChannelWorkspace.tsx`, `src/components/BlockCard.tsx`, `src/components/MarkdownProse.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/SearchWorkspace.tsx`: Switched `ChannelWorkspace` to server-paginated fetches (`?page=1&per=48` + `loadNextServerPage`), lexicographic ISO sorting, and ref-backed stable callbacks; wrapped `MarkdownProse`, `FeedLocalBlockCard`, and `FeedArenaBlockCard` in `React.memo`; removed per-card `useRouter()` from `BlockCard` and `FeedLocalBlockCard` (routing via stable `onNavigateChannel`); added intrinsic `width`/`height` attributes to card `<img>` tags; extracted lazy-mounted `ProfileEditModal` and collapsed duplicate nav reset checks in `ProfileWorkspace` with eager loading on the first 3 channel preview rows.
  - `src/components/AppChrome.tsx`, `src/components/TopBar.tsx`, `src/components/BlockLightbox.tsx`, `src/app/globals.css`: Split search query state into isolated `AppChromeSearchContext` (`useAppChromeSearch()`) and extracted memoized `TopBarSearchBox` with `AbortController` instant-search cancellation; extracted `BlockLightboxCommentComposer` and lazy-mounted `BlockLightboxEditModal` with `decoding="async"` + `fetchPriority="high"` stage images and timer cleanup on unmount; tied `.arena-block-cell` `contain-intrinsic-size` to `var(--arena-grid-min-col, 260px)`.
  - `src/lib/storage.ts`, `src/lib/sync-engine.ts`, `src/app/api/connections/route.ts`: Capped Sharp pool via `sharp.concurrency(2)` and UTF-8 sniffing to 8 KB; rewrote `verifyMediaFileSha256` to stream via 64 KB `createReadStream` chunks and exported lightweight `mediaFileExistsAndNonEmpty` (`fs.stat`); eliminated re-hashing of unchanged synced blocks and double-reading disk buffers during mirror/push; added per-run `authorCache`, per-page `inArray` block/connection prefetching, single set-based `NOT EXISTS` orphan reconciliation, 24h TTL gating on legacy ownership/timestamp repairs, batch `pending_push` comment prefetching, `selectDistinct` unchanged-channel skipping, and per-channel `withArenaConnectionRetry` locking across uploads, creates, and disconnects.
  - `src/lib/arena-deadlock-retry.ts`, `src/lib/queue.ts`, `src/worker/index.ts`: Added cross-process Redis `SET NX PX` channel locks with atomic Lua compare-and-delete release, automatic in-process FIFO fallback, `closeArenaLockRedis()` cleanup, and per-attempt lock acquisition so retry backoff sleeps never stall sibling writes; split BullMQ into `arena-interactive` (concurrency 4) and `arena-sync` (concurrency 2) queues/workers (preserving `createArenaBridgeWorker` export); extended job deduplication across `debounced-push-*` and `"prioritized"`/`"waiting-children"` states; removed redundant pre-push auto-prune and premature sweep timestamps; added a 15-second bounded graceful shutdown guard.
  - `src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/media-reclaim.ts`, `src/lib/media-access.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/media/[...key]/route.ts`: Added composite index `connections_channel_pin_pos_idx` (`channel_id, is_pinned DESC, position ASC, connected_at DESC`); capped `GET /api/channels/[slug]` chunked DB concurrency to 3; wired `DELETE /api/channels/[slug]` to cancel queued channel sync jobs and trigger `enqueueReclaimMedia` (with `setImmediate` DB-rechecked fallback); expanded bare and leading-slash path variants in `findReferencedMediaPathsInDb`; split `OR` path lookup in `GET /api/media/[...key]` into parallel indexed queries, added 15s SHA-256-hashed session LRU caching, and destroyed `createReadStream` handles on `request.signal` abort.
  - Legacy test alignment: Updated `.arena-block-cell` `contain-intrinsic-size` regex in `src/lib/pass25.test.ts`, `src/lib/pass33.test.ts`, and `src/lib/pass38.test.ts` to match `var(--arena-grid-min-col, 260px)` without removing any prior test coverage.
- **Deleted**:
  - `public/assets/aistudio/Pass_48_Render_Performance_Sync_Io_And_Worker_Isolation_042fc862.md`: Cleaned up prompt attachment to preserve Pass 29's zero-leaked-prompt invariant.

### Exact Verification Outputs (Pass 48)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **298 pass, 0 fail** across 45 files in `10.25s` (all 293 prior tests + 5 new tests in `src/lib/pass48.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled`.
- **Unresolved Items**: None.

---

## 34. Pass 49 Update — Canonical Block Media & Snippet Auto-Repair, Following/Followers Social Graph Sync & Quiet Imported Inspect Indicators

### Commit Message
`feat(media,social): canonical block auto-repair, social graph sync and quiet imported badges`

### Files Created / Modified
- **Created**:
  - `src/lib/block-media.ts`: Isomorphic canonical block classification (`inferCanonicalBlockClassification`), unified view presentation (`resolveBlockPresentation`), expanded safe embed allowlist (YouTube, Vimeo, SoundCloud, Spotify, Bandcamp, Loom, CodePen, Archive.org), and legacy bookmark placeholder cleanup.
  - `src/lib/block-repair.ts`: Automatic two-stage PostgreSQL block repair (`BLOCK_REPAIR_VERSION = 1`) — deterministic column/snapshot repair plus bounded SSRF-safe web enrichment (`max 12/pass`, concurrency `3`, single-attempt `webEnrichAttemptedAt` guard) via `repairDatabaseBlocks()` and non-blocking `triggerBackgroundBlockRepairOnce()`.
  - `src/lib/arena-social-sync.ts`: Server-side Are.na `Following` + `Followers` social graph sync (`syncArenaSocialGraph`) and local-first query (`listLocalArenaSocialGraph`) across PostgreSQL `arena_social_connections` and preview demo store (people & graph metadata only; channels mirrored strictly on demand).
  - `src/lib/local-import-lookup.ts`: Viewer-scoped batched indexed lookup (`annotateRemoteLocalImports`) enforcing `visibleChannelSql` / `visibleBlockSql` to annotate inspected remote Are.na channels and blocks with `localImport` metadata without leaking other users' private vault items.
  - `src/lib/block-media.test.ts`: 8 `node:test` suites covering canonical media reclassification, Spotify/Loom/YouTube/Vimeo embed generation, placeholder bookmark stripping, snapshot recovery, untrusted iframe host rejection, cross-view `resolveBlockPresentation`, demo block auto-repair, Following/Followers persistence, and local import lookup.
- **Modified**:
  - `src/lib/scraper.ts`, `src/lib/sync-dedupe.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`, `src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`, `src/app/api/blocks/route.ts`, `src/app/api/channels/[slug]/route.ts`: Normalized `Media`/`Embed`/`Link`/`Attachment` classification on ingest and demo bookmark creation, added `needsMediaRepair` sync fast-path gate, wired automatic non-blocking repair on sync and channel/block reads, and added demo-store social graph persistence + local import lookup.
  - `src/components/BlockCard.tsx`, `src/components/ChannelTableView.tsx`, `src/components/PresentationMode.tsx`, `src/components/BlockLightbox.tsx`: Unified all 4 views onto `resolveBlockPresentation()` so `Link` web snippets, allowlisted `Media` iframes, PDFs, audio, and video render consistently when switching views.
  - `src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/types.ts`: Added `arena_social_connections` table + enums + composite/unique indexes and extended shared types with `LocalBlockImportStatus`, `LocalChannelImportStatus`, `ArenaSocialRelation`, and local social graph fields.
  - `src/app/api/bridge/inspect/route.ts`, `src/app/api/arena/following/route.ts`: Annotated inspected remote channels/blocks and followed channels with `localImport`; added local-first `relation=following|followers` serving and CSRF-protected `POST /api/arena/following` social graph sync.
  - `src/components/ArenaConnectModal.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`: Added default-checked `Sync following & followers` option inside Connect modal, added `Following`/`Followers` rail + one-click `Sync People` + quiet `Imported` channel links inside Following page, and added quiet monochrome `Imported` indicators on inspected channel headers, channel cards, and individual block tiles.

### Exact Verification Outputs (Pass 49)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **306 pass, 0 fail** across 46 files in `9.79s` (all 298 prior tests + 8 new tests in `src/lib/block-media.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 41s`, `Generating static pages (24/24)`, exit code `0`.
- **Unresolved Items**: None.

---

## 35. Pass 50 Update — Seamless Are.na Desktop Canvas Header & Subtle Frosted-Glass Mobile Pill Dock

### Commit Message
`feat(nav): realign desktop canvas header with Are.na and refine subtle mobile frosted pill dock`

### Files Created / Modified
- **Created**:
  - `src/lib/pass50.test.ts`: 3 `node:test` suites verifying seamless borderless pure-matte desktop `<header>` (`bg-arena-bg`, zero `border-b`, zero glass/blur), direct `+ New channel` button alongside quiet `New +` dropdown and circular Avatar orb, removal of the heavy mobile bottom gradient vignette, 4-slot mobile pill invariants (`>=44px` touch targets, `env(safe-area-inset-bottom)`, zero Notifications), and 4-theme subtle `--spec-pill-*` tokens + popover-safe `contain: style` + `prefers-reduced-transparency` matte degradation.
- **Modified**:
  - `src/components/TopBar.tsx`: Removed `border-b border-arena-border` from the fixed desktop `<header>` so it blends seamlessly into the matte `var(--arena-bg)` canvas; added quiet borderless direct `+ New channel` button next to an unboxed `New +` dropdown trigger (`Add block` / `New channel`) and circular Avatar orb; removed the heavy bottom gradient vignette behind the mobile pill dock and refined the 4-slot pill capsule proportions (`h-[48px] max-w-[308px]`) with active-route tinting and `>=44px` targets.
  - `src/app/globals.css`: Calibrated lighter, cleaner `--spec-pill-bg`, `--spec-pill-filter` (`blur(12px) saturate(108%)`), `--spec-pill-border`, `--spec-pill-rim-top/side/bottom`, and tighter `--spec-shadow-pill` tokens across all four themes (`light`, `dark`, `dawn`, `dusk`) and wired `.arena-spec-pill` / `.arena-spec-pill::before` while preserving `contain: style;` and `prefers-reduced-transparency: reduce` matte fallback.
  - `src/lib/pass45.test.ts`: Updated the desktop `<header>` assertion from `border-arena-border` to `doesNotMatch(/\bborder-b\b/)` to enforce the new seamless canvas header without removing any prior test coverage.

### Exact Verification Outputs (Pass 50)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **309 pass, 0 fail** across 47 files in `9.50s` (all 306 prior tests + 3 new tests in `src/lib/pass50.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 34.6s`, `Generating static pages (24/24)`, exit code `0`.
- **Unresolved Items**: None.

---

## 36. Pass 51 Update — Universal Non-Executable Media Preservation, Live Animated GIFs, Are.na Sync Fidelity & Cross-App Visual Cohesion

### Commit Message
`feat(media,ui): preserve non-executable obscure media, animate GIFs directly and unify visual cohesion`

### Files Created / Modified
- **Created**:
  - `src/lib/pass51.test.ts`: 11 `node:test` suites covering executable/script/HTML blocking + verbatim storage of obscure non-executable formats (PSD, TIFF, WOFF2, GLB, EPUB, ZIP, JSON, unknown `.syx`), animated WebP detection + GIF `thumbFilePath === null` byte preservation, hardened `Content-Disposition: attachment` + sandbox CSP headers for obscure downloads, Are.na GIF `image.src` normalization and `Attachment` URL retention, `resolveBlockPresentation` GIF animation priority & format chips, snapshot media recovery + `BLOCK_REPAIR_VERSION >= 2`, expanded embed allowlist hosts (Giphy, Streamable, Sketchfab, Figma, Dailymotion), direct GIF/archive `scrapeUrl` storage without HTML parsing, and visual cohesion across `HomeWorkspace`, `ArenaHubWorkspace`, `SearchWorkspace`, `FollowingWorkspace`, and frosted-glass modals/popovers.
- **Modified**:
  - `src/lib/storage.ts`, `src/lib/media-access.ts`, `src/app/api/media/[...key]/route.ts`, `src/lib/upload-queue.ts`: Widened `AllowedMimeType` and `MIME_BY_EXT` for creative/archive/font/3D/office/data formats; blocked native executables (PE/ELF/Mach-O/Wasm), shebang scripts, active script extensions, and raw HTML while preserving any other non-executable file verbatim (`application/octet-stream` fallback with sanitized alphanumeric extensions); skipped static `.webp` thumbnailing for animated GIFs and animated WebPs (`isAnimatedWebpBuffer`); served non-inline obscure files with `Content-Disposition: attachment`, `Content-Security-Policy: default-src 'none'; sandbox`, and `X-Content-Type-Options: nosniff`.
  - `src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`, `src/lib/quota-pruner.ts`, `src/lib/arena-mirror.ts`, `src/lib/demo-store.ts`, `src/lib/scraper.ts`, `src/app/api/blocks/route.ts`, `src/lib/types.ts`: Raised Are.na media mirror ceiling to 50 MB; updated `readArenaImageUrls()` to prioritize animated `image.src` for GIFs; preserved ordered CDN fallbacks and safe remote CDN URLs on transient mirror failures; stopped overwriting `Attachment` `localFilePath` with preview JPEGs; persisted `image`/`attachment` snapshot metadata with `blockRepairVersion`; added `"Media"` to `isArenaBlockSubject()`; updated `scrapeUrl()` to store direct browser-renderable images/GIFs as `"Image"` and direct non-HTML files/archives/PSD/TIFF as `"Attachment"` (gracefully returning safe `Link` metadata on blocked executables) without feeding binary responses to `cheerio`.
  - `src/lib/block-media.ts`, `src/lib/block-repair.ts`: Bumped `BLOCK_REPAIR_VERSION = 2` to recover missing media paths from `arenaSnapshotJson` and clear legacy static `.webp` thumbnails on animated GIFs; expanded strict HTTPS embed allowlist & canonical URL detection (Giphy, Tenor, Streamable, Wistia, Mixcloud, Figma, Observable, Sketchfab, Dailymotion); updated `resolveBlockPresentation()` to expose `isAnimatedImage`, prefer original animated media over `.webp` thumbnails, and emit crisp format chips (`GIF`, `PSD`, `TIFF`, `EPUB`, `ZIP`, `3D`, `FONT`, etc.).
  - `src/components/HomeWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`, `src/components/BlockLightbox.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/AddBlockModal.tsx`, `src/components/NewChannelModal.tsx`, `src/components/ArenaConnectModal.tsx`, `src/components/ConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`: Unified Home feed cards and Bridge remote tiles onto `resolveBlockPresentation()`, borderless `arena-block-stage`, consistent micro-chips, and centered muted captions; added `<video>`/`<audio>` playback, obscure `Attachment` format/size/MIME metadata card, and missing-image fallback tile in `BlockLightbox`; removed heavy header `border-b` dividers across Search, Following, and Bridge; aligned frosted-glass internal dividers to `border-[var(--arena-glass-border)]` while preserving pure matte Tier 0 inside `BlockLightbox` (`surface="matte"`).

### Exact Verification Outputs (Pass 51)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **320 pass, 0 fail** across 48 files in `9.22s` (all 309 prior tests + 11 new tests in `src/lib/pass51.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 36.4s`, `Generating static pages (24/24)`, exit code `0`.
- **Unresolved Items**: None.

---

## 37. Pass 52 Update — 500 MB Streaming Uploads, Ultra-High-Res Imaging (TIFF/PSD/BMP/HEIC/JPEG XL), Local-Only Sync Boundaries & Six Interactive Lightbox Viewers

### Commit Message
`feat(media,lightbox): add 500 MB streaming uploads, ultra-high-res & JXL imaging, local-only sync boundaries and native Lightbox viewers`

### Files Created / Modified
- **Created**:
  - `src/lib/media-decoders.ts`: Pure Node/TypeScript decoders and inspectors — 24/32/8-bit Windows BMP decoder (`decodeBmpToRgba`), Adobe Photoshop 8BPS v1 flattened composite decoder (`decodePsdCompositeToRgba`, Raw & PackBits RLE across RGB/Grayscale/CMYK), JPEG XL naked codestream (`FF 0A`) & ISOBMFF (`JXL ` / `jxlc` / `jxlp` / `colr`) SizeHeader parser (`parseJxlHeaderSpecs`), TIFF IFD0/ExifIFD EXIF metadata & ICC color profile parsers (`parseExifBuffer`, `parseIccProfileName`, `extractImageSpecsFromSharpMetadata`), zip-bomb-safe zero-decompression ZIP/EPUB central-directory reader (`readZipCentralDirectory`), and bounded RFC-4180 CSV/TSV/JSON/code parser (`parseDelimitedTable`, `parseStructuredTextPreview`).
  - `src/lib/arena-sync-policy.ts`: Explicit Are.na push eligibility boundary (`ARENA_MAX_PUSH_BYTES = 15 MB` + MIME allowlist) marking oversized or unsupported local masters `local_only` with clear reasons instead of compressing or failing sync.
  - `src/app/api/blocks/upload/route.ts`: Constant-memory raw binary streaming upload route (`POST /api/blocks/upload`) supporting up to 500 MB (25 MB in preview demo mode) with CSRF/auth guards, channel ownership enforcement, fast-fail `Content-Length`, `storeMediaStream`, `evaluateArenaPushEligibility`, `localMediaMeta` persistence, and media auth cache invalidation.
  - `src/app/api/blocks/[id]/inspect/route.ts`: Viewer-gated (`visibleBlockSql` / demo lookup) deep inspection API returning EXIF/ICC/megapixel specs, sanitized zero-decompression archive trees (plus EPUB book metadata), bounded 512 KB structured data previews, and `localOnlyReason`.
  - `src/components/viewers/ZoomPanImageStage.tsx`: Interactive Lightbox zoom/pan loupe (`Fit`, `100%`, `200%`, `400%`, wheel/double-click zoom, pointer drag-pan, crisp pixel-grid toggle, natural megapixel readout, and graceful fallback for unsupported formats like JXL).
  - `src/components/viewers/FontSpecimenViewer.tsx`: Live editable Font Type Specimen Playground via browser `FontFace` API (size, tracking, leading sliders + Specimen/Alphabet/Paragraph/Glyphs presets).
  - `src/components/viewers/DataDocumentViewer.tsx`: Sortable/searchable CSV/TSV data table, formatted/tree/raw JSON viewer, Markdown prose + raw toggle, and line-numbered monospace code/text reader.
  - `src/components/viewers/ArchiveTreeViewer.tsx`: Searchable monochrome file-tree browser for ZIP, EPUB, CBZ, Office, Sketch, and Figma archives with EPUB book metadata and compression savings summary.
  - `src/components/viewers/EnhancedMediaPlayer.tsx`: Monochrome editorial video/audio player with timeline scrubber, buffered progress, playback speed (`0.5×–2×`), loop, volume/mute, fullscreen, and Web Audio decoded waveform bar preview (capped at 30 MB).
  - `src/components/viewers/Model3DOrbitViewer.tsx`: Dynamically imported Three.js interactive 3D orbit viewer (`.glb`, `.gltf`, `.obj`, `.stl`) with `RoomEnvironment` IBL, 3-point studio lighting, software-WebGL detection, on-demand coalesced rendering, `webglcontextlost` recovery, full resource disposal, and collapsible pure-matte bottom control dock (zero `backdrop-filter` over WebGL).
  - `src/components/viewers/InlinePdfViewer.tsx`: Inline PDF viewer with page-jump navigation (`#page=N`), open-in-tab, and download actions.
  - `src/lib/pass52.test.ts`: 9 `node:test` suites covering BMP/PSD/JXL decoders & previews, EXIF/ICC parsing, zero-decompression ZIP/EPUB inspection, RFC-4180 CSV & JSON previewing, streaming disk uploads with mid-stream byte caps & executable rejection, Are.na local-only sync boundaries, `resolveBlockPresentation` viewer flags, and route/Three.js architectural invariants.
- **Modified**:
  - `package.json`, `next.config.ts`: Added `three` and `@types/three`; added `blob:` to `font-src` and `connect-src` CSP directives.
  - `src/lib/storage.ts`, `src/lib/demo-mode.ts`, `src/lib/scraper.ts`, `src/lib/block-media.ts`, `src/lib/sync-engine.ts`, `src/app/api/blocks/route.ts`: Raised default local upload limit to 500 MB (25 MB in demo mode), upgraded WebP grid previews to 1200px (`quality: 84`), raised Sharp `limitInputPixels` to 500 MP, added `storeMediaStream` + `UploadTooLargeError`, enabled previews & specs for TIFF/PSD/BMP/HEIC/JXL, exposed `lightboxImageUrl` and specialized viewer flags, and guarded Are.na background push sync to cleanly mark ineligible files `local_only`.
  - `src/lib/upload-queue.ts`, `src/lib/upload-toast.ts`, `src/components/UploadProgressToast.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/AddBlockCard.tsx`, `src/components/AddBlockModal.tsx`, `src/components/BlockLightbox.tsx`: Wired `streamUploadFileWithProgress` with real-time byte-weighted upload progress across workspaces and integrated all 7 Lightbox viewers plus hairline EXIF/ICC/megapixel/local-only `<dl>` metadata rows.
  - `src/lib/pass43.test.ts`: Updated default `resolveMaxUploadBytes` expectations from 50 MB to 500 MB.

### Exact Verification Outputs (Pass 52)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **329 pass, 0 fail** across 49 files in `9.36s` (all 320 prior tests + 9 new tests in `src/lib/pass52.test.ts`).
- **ESLint (`npm run lint` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Dependency Audit (`npm audit --omit=dev`)**: `0` vulnerabilities introduced by `three` (pre-existing upstream transitive advisories in `cheerio`/`drizzle-kit`/`next` require breaking major upgrades).
- **Production Build (`NODE_ENV=production npm run build`)**: `Compiled successfully in 41s`, `Generating static pages (24/24)`, exit code `0`, First Load JS shared `103 kB`.
- **Unresolved Items**: None.

---

## 38. Pass 53 Update — Overlapping-Layer Coordinator, Universal Portaling & Adaptive Toast Cohesion

### Commit Message
`fix(ui,layers): unify floating-layer coordinator, portal all nav/popover/modal overlays, and add adaptive mobile toast clearance`

### Files Created / Modified
- **Created**:
  - `src/lib/floating-layer.ts`: Canonical `Z_INDEX_LADDER` (`10` sticky table header -> `20` hover scrims -> `30` desktop header / active card -> `40` mobile pill dock -> `50` portaled nav menus & dock sheets -> `55` portaled floating popovers -> `58` drag-and-drop upload veil -> `60` portaled modals -> `70` fullscreen viewers -> `75` nested edit modal -> `77` unified toast stack -> `80` vault splash -> `85` command palette), exclusive single-popover coordinator (`activateFloatingLayer`, `releaseFloatingLayer`, `dismissAllFloatingLayers`), and fullscreen overlay registry (`registerFullscreenOverlay`, `hasActiveFullscreenOverlay`, `subscribeFullscreenOverlay`).
  - `src/hooks/use-floating-layer.ts`: Client React hooks (`useIsClient`, `useExclusiveFloatingLayer`, `useDismissFloatingLayersOnOpen`, `useFullscreenOverlayRegistration`, `useHasFullscreenOverlay`).
  - `src/components/DiscoveryConnectPopover.tsx`: Extracted portaled `z-[55]` monochrome frosted-glass (`LiquidGlassSurface variant="popover"`) connect picker for ephemeral Explore/Discovery items with `AnimatePresence`, `glassPopoverVariants`, viewport clamping, and exclusive popover coordination, preserving pure Tier 0 matte separation in `DiscoveryFeedPanel.tsx`.
  - `src/lib/pass53.test.ts`: 9 `node:test` suites verifying `Z_INDEX_LADDER` monotonicity, single-active popover exclusivity, safe throwing-callback cleanup, fullscreen overlay toast clearance tracking, `align: "center"` + `preferPlacement: "top"` viewport clamping, universal `document.body` portaling across all 5 TopBar menus, 5 floating popovers, and 6 modals, `z-[58]` drag veil header clearance, and unified adaptive `z-[77]` toast stack invariants.
- **Modified**:
  - `src/lib/popover-position.ts`, `src/hooks/use-clamped-popover-position.ts`: Added backwards-compatible `align: "center"`, `preferPlacement: "top" | "bottom"`, and `matchTriggerWidth` measurement support for portaled navigation dropdowns and upward mobile dock sheets.
  - `src/components/TopBar.tsx`: Portaled all 5 desktop dropdowns and mobile dock sheets (`topbar-search-dropdown`, `desktop-create-menu`, `topbar-profile-menu`, `mobile-create-sheet`, `mobile-profile-sheet`) to `document.body` at `fixed z-[50]` (eliminating `z-[30]` header and `z-[40]` dock stacking-context traps) with viewport-clamped anchor math, cross-portal outside-click checks, and exclusive single-popover coordination.
  - `src/components/BlockCardActionMenu.tsx`, `src/components/ConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/QuietInfoPopover.tsx`, `src/components/DiscoveryFeedPanel.tsx`: Wired all floating popovers to `useExclusiveFloatingLayer`, portaled `QuietInfoPopover` and `DiscoveryConnectPopover` to `document.body` at `fixed z-[55]` with viewport clamping.
  - `src/components/AddBlockModal.tsx`, `src/components/NewChannelModal.tsx`, `src/components/ArenaConnectModal.tsx`, `src/components/GuestAuthPromptModal.tsx`, `src/components/EditToggleModal.tsx`, `src/components/settings/AutoPruneQuotaSection.tsx`: Portaled every `z-[60]` application modal to `document.body` and wired `useDismissFloatingLayersOnOpen` so opening any modal dismisses stray popovers underneath.
  - `src/components/BlockLightbox.tsx`, `src/components/PresentationMode.tsx`, `src/components/VaultOverlayProvider.tsx`, `src/components/ChannelWorkspace.tsx`: Dismissed floating popovers when fullscreen viewers, vault splash, or file dragging activate; registered `BlockLightbox` modal and portaled `PresentationMode` (`z-[70]`, animated `AnimatePresence` caption bar) in the fullscreen overlay store; portaled `ChannelWorkspace`'s drag-and-drop upload veil to `z-[58]` with `AnimatePresence` opacity fade, desktop header clearance (`min-[521px]:top-[67px]`), and updated 500 MB format hints.
  - `src/components/AppChrome.tsx`, `src/components/SyncToastProvider.tsx`, `src/components/UploadProgressToast.tsx`: Dismissed floating layers on route navigation; extracted memoized `UnifiedToastStack` (`data-toast-stack="true"`, `z-[77]`) with adaptive mobile top clearance (`safe-area-inset-top + 60px` while Lightbox or Presentation Mode is open, `+12px` otherwise) and harmonized width/typography bounds across upload and sync pills.

### Exact Verification Outputs (Pass 53)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **338 pass, 0 fail** across 50 files in `9.66s` (all 329 prior tests + 9 new tests in `src/lib/pass53.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Build succeeded cleanly (`0 errors`).
- **Unresolved Items**: None.

---

## 39. Pass 54 Update — Explore Media Serving, GIF Preservation, Are.na CDN Auto-Heal & Unified PDF/EPUB Lightbox Viewers

### Commit Message
`fix(media,explore,lightbox): authorize discovery-cache media, preserve GIFs and attachments on Explore, add Are.na CDN auto-heal, and unify PDF/EPUB cover fallbacks`

### Root Causes Addressed
1. **Production Explore 404s**: `/api/media/[...key]` previously checked only `blocks.localFilePath`, `blocks.thumbFilePath`, and `users.avatarPath` — never `discoveryItems.thumbPath` or `metadataJson->>'cachedAssetPath'` — causing every cached Explore thumbnail (`discovery-cache/*`) to fail closed with `404` while user-owned blocks rendered fine.
2. **Explore Lightbox Viewer Bypass & Stripped Media Metadata**: `BlockLightbox` previously skipped `resolveBlockPresentation` for ephemeral Explore items (`isEphemeralDiscovery`), and Explore ingestion flattened animated GIFs into static WebP thumbnails while dropping attachment/PDF/EPUB URLs and Are.na CDN fallback chains.
3. **False Unsupported-Format Blame**: `ZoomPanImageStage` blamed browser format support whenever an `<img>` failed to load (even for standard JPEG/PNG/GIF/WebP files hitting a 404 or transient CDN miss) instead of cycling fallback URLs, auto-healing from Are.na, and reporting honest load errors.

### Files Created / Modified
- **Created**:
  - `src/lib/media-heal.ts`: Viewer-gated (`visibleBlockSql`) vault block auto-heal (`healVaultBlockMedia`) and Explore cache auto-heal (`healDiscoveryItemMedia`) fetching exclusively from stored block/snapshot URLs or live Are.na v3 metadata via `ssrfSafeFetch`, validating bytes via `detectAllowedFileType` / `storeMediaBuffer` / `cacheDiscoveryAssetFromUrl`, and invalidating the media auth cache.
  - `src/app/api/media/heal/route.ts`: CSRF-protected (`isAllowedCookieOrigin`) `POST /api/media/heal` endpoint validated with `zod` for on-demand image and attachment healing.
  - `src/lib/pass54.test.ts`: 8 `node:test` suites covering `discovery-cache` fail-closed authorization, safe header MIME sniffing (refusing HTML/SVG/PE/ELF), inline vs. sandboxed response headers, magic-byte detection on noisy scraped URLs while still blocking `.jar`/`.apk`/scripts/binaries, animated GIF preservation in `discovery-cache/`, Are.na v2/v3 snapshot fallback URL extraction, extensionless image + title-hinted PDF/EPUB classification, and route/viewer static invariants.
- **Modified**:
  - `src/lib/media-access.ts`, `src/app/api/media/[...key]/route.ts`, `src/lib/storage.ts`: Authorized referenced `discovery-cache/` keys via two parallel indexed lookups (`thumbPath` and `metadataJson->>'cachedAssetPath'`, preserving Pass 48's split-OR invariant and failing closed on unreferenced files), added 64-byte safe inline MIME sniffing (`sniffSafeInlineMimeFromHeader`) for extensionless/`.bin` rasters/PDFs/media while keeping SVG/HTML/unknown strictly sandboxed, added `.apng`/`.jfif`/`.pjpeg`/`.heif`, and prioritized strong safe binary magic headers ahead of noisy URL extensions while keeping native executables, scripts, and `.jar`/`.apk`/`.war` ZIPs strictly blocked.
  - `src/lib/types.ts`, `src/lib/arena-bridge-parser.ts`, `src/lib/cache-budget.ts`, `src/lib/discovery-arena.ts`, `src/app/api/feed/discovery/route.ts`, `src/lib/demo-store.ts`, `src/lib/arena-bridge-core.ts`, `src/app/api/blocks/[id]/route.ts`, `src/app/api/blocks/[id]/inspect/route.ts`: Preserved animated GIFs and animated WebPs verbatim in `discovery-cache/`, added `cacheDiscoveryAssetFromUrl` (32 MB cap, SSRF-safe) + auth cache invalidation on GC, persisted full Are.na attachment/embed/fallback CDN metadata on Explore items & permalinks, and enabled `/api/blocks/arena-<id>/inspect` + vault block auto-heal before ZIP/EPUB/image inspection.
  - `src/lib/block-media.ts`, `src/components/viewers/ZoomPanImageStage.tsx`, `src/components/viewers/InlinePdfViewer.tsx`, `src/components/viewers/ArchiveTreeViewer.tsx`, `src/components/BlockLightbox.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/BlockCard.tsx`: Unified `resolveBlockPresentation` across vault and Explore Lightbox items, added multi-candidate URL fallbacks + one-shot background auto-heal across Lightbox, Explore grid, and channel grid cards, added `Document | Cover` toggle and cover preview fallbacks to `InlinePdfViewer` and `ArchiveTreeViewer` (including automatic same-origin caching of remote Are.na PDFs), and restricted `ZoomPanImageStage` unsupported-format copy strictly to genuinely non-browser-native formats (PSD/TIFF/HEIC/JXL/RAW/EPS/AI).

### Exact Verification Outputs (Pass 54)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **346 pass, 0 fail** across 51 files in `9.80s` (all 338 prior tests + 8 new tests in `src/lib/pass54.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Build succeeded cleanly (`0 errors`).
- **Unresolved Items**: None.

---

## 40. Pass 56 Update — Search Empty-Query Crash Fix, Mirrored Channel Connector Attribution, Feed Deduplication & Refresh Responsiveness

### Commit Message
`fix(search,sync,feed): remove PostgreSQL ORDER BY 0 crash, redact raw SQL errors, attribute mirrored external connections accurately, deduplicate unified Feed, and eliminate refresh stalls`

### Root Causes Addressed
1. **Broken Search (`ORDER BY 0 DESC`)**: `/api/search` substituted `sql<number>\`0\`` for empty-query relevance ranks, which PostgreSQL interprets as column ordinal `0` (`ERROR: ORDER BY position 0 is not in select list`), breaking Search whenever opened before typing a query; raw Drizzle `Failed query:` SQL was also surfaced in the UI.
2. **Wrong Connector Attribution & Duplicate Feed Entries on Mirrored External Channels**: Pulling or mirroring external Are.na channels previously stamped `connections.connected_by_id` with the local syncing user instead of `remoteBlock.connection?.connected_by` (falling back to the external channel owner), and `mergeUnifiedFeedItems` rendered both the local mirrored group and the live Are.na feed activity back-to-back.
3. **~1-Second Refresh Stall**: `/api/arena/feed` synchronously `await`ed up to 12 sequential external image fetches and Sharp transcodes (`cacheViewedArenaBlocks`) before responding; on the client, `HomeWorkspace` eagerly mounted hidden `createPortal` connect popovers on every Feed card and blocked initial Feed render behind `Promise.all` with `/api/channels`.

### Files Created / Modified
- **Created**:
  - `src/lib/pass56.test.ts`: 5 `node:test` tests covering empty-query Search `ORDER BY`, raw Drizzle SQL redaction in `sanitizeServerError`, remote connector attribution & idempotent startup DB repair, unified Feed deduplication (full overlap, partial overlap, and Arena-only filter), and non-blocking `/api/arena/feed` + lazy Feed popovers.
- **Modified**:
  - `src/app/api/search/route.ts`, `src/lib/api-helpers.ts`: Conditionally include relevance rank expressions in `.orderBy(...)` only when `q` is non-empty (sorting empty Search queries strictly by recency) and redact raw `Failed query:` Drizzle errors in `sanitizeServerError`.
  - `src/lib/sync-engine.ts`, `src/lib/arena-bridge-core.ts`, `src/db/migrate.ts`: Resolve `connection.connected_by` with external-owner fallback when syncing or mirroring external channels, repair misattributed rows on sync, and run an idempotent startup SQL repair in `STARTUP_DDL_STATEMENTS`.
  - `src/lib/unified-feed.ts`: Deduplicate overlapping `(channel, arenaBlockId)` entries between local mirrored groups and live Are.na feed groups when viewing `All`.
  - `src/app/api/arena/feed/route.ts`, `src/components/HomeWorkspace.tsx`: Schedule `cacheViewedArenaBlocks` / `cacheDemoDiscoveryBlocks` via Next.js `after()` so `/api/arena/feed` flushes immediately, lazily mount `ConnectPopover` / `BridgeConnectPopover` on first click in Feed cards, and decouple `/api/channels` from blocking initial Feed paint.

### Exact Verification Outputs (Pass 56)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **356 pass, 0 fail** across 53 files in `9.58s` (all 351 prior tests + 5 new tests in `src/lib/pass56.test.ts`).
- **ESLint (`./node_modules/.bin/eslint` across all 8 modified source files)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet`)**: Build succeeded cleanly (`0 errors`).
- **Unresolved Items**: None.

---

## 41. Pass 56 Update — Server-Side Global Sorting & Pagination Integrity (Zero-Scroll Sort Views)

### Commit Message
`fix(sort): server-side global sorting and pagination across channels, profile, vault and discovery`

### Root Causes Addressed
1. **Partial-Slice Client Sorting in Channels (`ChannelWorkspace` & `ChannelTableView`)**: Channel grid/table sorts previously sorted only the currently loaded 48-block page client-side instead of querying the full channel sorted in SQL before `LIMIT`/`OFFSET`, forcing users to scroll through every page before seeing oldest, alphabetical, or most-connected items.
2. **Truncated Profile Sorting & Pagination (`GET /api/users/[username]` & `ProfileWorkspace`)**: Profile authored blocks previously applied `.limit(96)` before JS-sorting `connections`, collected blocks fetched a hardcoded 180 newest connections before deduplicating in JS, `counts` reported page length instead of true `COUNT(*)`, and `ProfileWorkspace` did not load server page 2+.
3. **Hardcoded Vault Cap & Demo Pre-Slice Filtering (`GET /api/blocks`, `GET /api/channels`, `OfflineVaultWorkspace`)**: `OfflineVaultWorkspace` hardcoded `/api/blocks?limit=100` without server offset pagination, `/api/blocks` and `/api/channels` ignored `sort`, and demo mode sliced 100 blocks before filtering `q`.
4. **Discovery Feed Client Re-Shuffling & Candidate Pool Truncation (`GET /api/feed/discovery` & `DiscoveryFeedPanel`)**: `DiscoveryFeedPanel` re-sorted/re-shuffled server-ordered `items` client-side in `buildInitialSegment` and dropped active `apiSort` + `asOf` on load-more; `/api/feed/discovery` truncated ranked pools to only the 350 newest rows, excluding older high-connection blocks.

### Files Modified
- **Types & Demo Store Parity**: `src/lib/types.ts`, `src/lib/demo-store.ts` — Added explicit sort union types and mirrored exact server sort + tie-breaker + filter-before-slice + pagination behavior in `getDemoChannelDetail`, `getDemoProfile`, `listDemoBlocks`, and `listDemoChannels`.
- **Channel Sorting**: `src/app/api/channels/[slug]/route.ts`, `src/components/ChannelWorkspace.tsx`, `src/components/ChannelTableView.tsx` — Added allowlisted `sort` (`manual | newest | oldest | title | type | origin | connections`) and `dir` (`asc | desc`) applied in SQL `ORDER BY` before `LIMIT`/`OFFSET` (pinned-first strictly in `manual` mode; correlated connection-count subquery for `connections`), lifted table sort state into `ChannelWorkspace`, removed all client-side `.sort()`, wired page-1 reset & race-guarded pagination on sort change, and guarded optimistic live insertions and drag-reorder.
- **Profile Sorting & Server Pagination**: `src/app/api/users/[username]/route.ts`, `src/components/ProfileWorkspace.tsx` — Extended `parseSort` (`updated | newest | oldest | alpha | connections`), added SQL `ORDER BY` before `LIMIT`/`OFFSET` across channels, authored blocks, and SQL-deduplicated `collectedSubquery` blocks, returned true `COUNT(*)` / `COUNT(DISTINCT)` totals, removed post-`LIMIT` JS sorts, and wired server `blocksPage`/`blocksPer=48` pagination into `ProfileWorkspace` Blocks and Collected tabs while preserving the 3-option Order rail.
- **Blocks, Channels & Offline Vault**: `src/app/api/blocks/route.ts`, `src/app/api/channels/route.ts`, `src/components/OfflineVaultWorkspace.tsx` — Added allowlisted server `sort` params with SQL `ORDER BY` before `LIMIT`/`OFFSET`, moved demo `q` filtering before slicing in `listDemoBlocks`, and replaced the hardcoded 100-block fetch in `OfflineVaultWorkspace` with server-paginated `/api/blocks?limit=48&offset=...&sort=newest`.
- **Discovery Feed**: `src/app/api/feed/discovery/route.ts`, `src/components/DiscoveryFeedPanel.tsx` — Expanded `sort=ranked` candidate pools with parallel top-connected vault and discovery queries deduplicated by ID, preserved exact server-ordered `items` in `buildInitialSegment` (two-pointer merge in `recent` mode and even channel interleaving in `random` mode), and forwarded active `apiSort` + `asOf` in `handleLoadMoreFromArena`.
- **Tests**: `src/lib/pass56.test.ts` (appended 4 new `node:test` suites preserving all 5 prior tests), `src/lib/pass47.test.ts`, `src/lib/pass48.test.ts`.

### Exact Verification Outputs (Pass 56 — Server-Side Global Sorting)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **360 pass, 0 fail** across 53 files in `9.59s` (all 356 prior tests + 4 new server-side sorting & pagination tests in `src/lib/pass56.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Build succeeded cleanly (`0 errors`).
- **Unresolved Items**: None.

---

## 42. Pass 57 Update — Fluid Scalable Are.na Margins & 100% Areal Variable Font Parity

### Commit Message
`style(ui): fluid scalable arena margins and 100% areal variable font parity`

### Root Causes Addressed
1. **Step-Function Margin Jumps at `521px`**: Static desktop px tokens (`44/65/85px`) jumped abruptly from mobile (`16/20/28px`) at `521px`, consuming 25%–32.6% of viewport width on tablets and narrow desktop windows.
2. **`SettingsWorkspace` & `TopBar` Horizontal Edge Misalignment**: `.arena-settings-shell` centered at `max-width: 1440px; margin-inline: auto;` (shifting inward on `> 1440px` monitors), `TopBar` right-edge padding used static `pr-4` instead of `pr-[var(--arena-page-px)]`, the left logo spacer lacked a `28px` safe floor, and `SettingsWorkspace` / `OfflineVaultWorkspace` overrode `.arena-page-shell`'s unified `48px` desktop bottom rhythm.
3. **Density-Token Bypasses & Workspace Title Drift**: `HomeWorkspace` hardcoded feed spacers (`h-[35px]`) and gaps (`gap-x-[15px] gap-y-[45px]`), `DiscoveryFeedPanel` duplicated `.arena-block-grid` inline, `ArenaHubWorkspace` used legacy `arena-grid`, and page titles drifted across `ArenaHubWorkspace`, `NotificationsWorkspace`, and `OfflineVaultWorkspace` (plus bespoke `22.5deg` rotated slash bars).
4. **Incomplete Areal Variable Font Mirroring**: `localFont` omitted explicit `weight: "100 900"` / `style: "normal"`, `html` lacked `font-synthesis-weight: none`, and `--font-mono` pointed to system monospace fallbacks instead of Areal's native `"MONO" 1` variable axis.

### Files Created / Modified
- **Created**:
  - `src/lib/pass57.test.ts`: 3 `node:test` suites verifying Areal variable font configuration (`weight: "100 900"`, `style: "normal"`), `--font-mono` + `"MONO" 1` + `tabular-nums` + `font-synthesis-weight: none`, fluid `clamp()` spacing curves across all 3 density tiers, preserved mobile safe-area clearances, flush `.arena-settings-shell` alignment, `TopBar` edge alignment, density-tokenized `HomeWorkspace` gaps, `.arena-block-grid` standardization, and unified page headings.
- **Modified**:
  - `src/app/layout.tsx`, `src/app/globals.css`: Declared explicit `weight: "100 900"` and `style: "normal"` on `areal.woff2`, disabled synthetic bolding (`font-synthesis-weight: none` on `html`), wired `--font-mono`, `code/pre/kbd`, `.font-mono`, and `.arena-mono-axis` to `var(--font-areal)` with `"MONO" 1` and `tabular-nums`, replaced static density margins/top-padding/section-gaps with fluid `clamp()` curves across Compact/Comfortable/Spacious tiers, and removed `max-width: 1440px; margin-inline: auto;` from `.arena-settings-shell` (retaining comfortable reading measure on `.arena-settings-column`).
  - `src/components/TopBar.tsx`, `src/components/SettingsWorkspace.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/ArenaHubWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`: Aligned `TopBar` right padding to `pr-[var(--arena-page-px)]` and guarded the left logo spacer with `min-w-[28px] w-[max(28px,calc(var(--arena-page-px)-16px))]`, removed inconsistent desktop `min-[521px]:pb-*` shell overrides, wired `HomeWorkspace` feed spacers/gaps to `--arena-section-gap` and `--arena-grid-gap-x/y`, standardized `DiscoveryFeedPanel` and `ArenaHubWorkspace` onto `.arena-block-grid`, unified workspace headings to `text-2xl font-medium tracking-tight md:text-3xl`, and replaced custom `22.5deg` rotated slash bars with standard `/` breadcrumbs.
  - `src/lib/pass37.test.ts`, `src/lib/pass50.test.ts`, `src/lib/pass55.test.ts`: Reconciled superseded static token/spacer/inline-grid assertions to match Pass 57 fluid curves, guarded spacer floor, and shared `.arena-block-grid` without reducing prior coverage.

### Exact Verification Outputs (Pass 57)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **363 pass, 0 fail** across 54 files in `10.79s` (all 360 prior tests + 3 new tests in `src/lib/pass57.test.ts`).
- **ESLint (`lint_applet` / `eslint .` and targeted `--max-warnings=0`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Build succeeded cleanly (`0 errors`).
- **Unresolved Items**: None.

---

## 43. Pass 58 Update — Airy Detail Views, Guaranteed Media Fit & Eliminating Nested Scroll Windows

### Commit Message
`fix(lightbox): clip-free media fit, airy margins and unified detail scrolling`

### Root Causes Addressed
1. **Desktop Flex Top-Clipping (`BlockLightbox`)**: The scrollable gallery stage previously paired `justify-center` with `min-[521px]:overflow-y-auto`, causing tall Text, PDF, Link, and Archive blocks to overflow above the top scroll edge.
2. **Image Stage Height Miscalculation & Duplicate Spec Readout (`ZoomPanImageStage` & `BlockLightbox`)**: `ZoomPanImageStage` reserved `8.5rem` on desktop and `3.5rem` on mobile while `BlockLightbox` rendered a second `W × H · MP` spec line below it, triggering spurious vertical scrollbars on tall/square images and clipping wrapped mobile readouts.
3. **Mobile `Link`/`Channel` Clipping & Unbounded `/block/[id]` Desktop Split (`BlockLightbox`)**: `isAutoHeightStageType` omitted `"Link"` and `"Channel"` (trapping them inside `h-[50dvh]` with `px-0`), and `mode="page"` used `min-h-[calc(100dvh-57px)]` instead of locking desktop split framing.
4. **Competing Nested Scrollboxes (`InlinePdfViewer`, `ArchiveTreeViewer`, `DataDocumentViewer`, `ConnectPopover`, `BlockLightbox`, `AddBlockModal`)**: Fixed inner `max-h-*` containers trapped wheel and touch scrolling inside already-scrollable stages, inspector rails, and modals.

### Files Created / Modified
- **Created**:
  - `src/lib/pass58.test.ts`: 3 `node:test` suites verifying clip-free desktop stage centering (`min-[521px]:my-auto`, generous `px-12 py-10` matte margins, zero `justify-center` on the scrollable stage), locked desktop `mode="page"` height, mobile auto-height `"Link"`/`"Channel"` stages with `px-3 py-3` matte padding, exact `ZoomPanImageStage` desktop/mobile viewport bounds (`calc(100dvh-13rem)` / `calc(50dvh-4.5rem)`) with deduplicated spec readout, viewport-bound/cover-first PDF/Archive/Data viewers, and `<= 16` native-scroll inline channel pickers.
- **Modified**:
  - `src/components/BlockLightbox.tsx`: Removed `justify-center` from the scrollable stage, widened desktop padding to `min-[521px]:px-12 min-[521px]:py-10`, added `min-[521px]:my-auto` (plus `max-[520px]:my-auto` for fixed-stage images) on the inner stage wrapper, locked `mode="page"` desktop height (`min-[521px]:h-[calc(100dvh-57px)] min-[521px]:overflow-hidden`), expanded `isAutoHeightStageType` to include `"Link"` and `"Channel"`, updated mobile stage padding to `max-[520px]:px-3 max-[520px]:py-3`, passed `fileSizeBytes` to `ZoomPanImageStage` while suppressing the duplicate outer spec line when active, and removed the inner scrollbox on the Discovery channel picker for `<= 16` channels (`max-h-72` only when `> 16`).
  - `src/components/viewers/ZoomPanImageStage.tsx`: Added optional `fileSizeBytes` prop and unified quiet metadata readout (`dimensions · MP · zoom% · mimeType · size`), and updated image/zoom height bounds to `calc(100dvh-13rem)` on desktop and `calc(50dvh-4.5rem)` on mobile.
  - `src/components/viewers/InlinePdfViewer.tsx`: Added SSR-safe `<= 520px` compact viewport detection so mobile PDFs default to `"cover"` view when a cover image is available, capped mobile document iframe to `h-[52dvh] min-h-[300px]`, and bounded desktop iframe to `min-[521px]:h-[calc(100dvh-14rem)] min-[521px]:min-h-[380px] min-[521px]:max-h-[820px]`.
  - `src/components/viewers/ArchiveTreeViewer.tsx`, `src/components/viewers/DataDocumentViewer.tsx`: Removed mobile vertical `max-h-*` traps (`max-[520px]:max-h-none max-[520px]:overflow-y-visible`) while keeping `overflow-x-auto` for wide data tables and tying desktop max-height to `min-[521px]:max-h-[calc(100dvh-15rem)]`.
  - `src/components/ConnectPopover.tsx`, `src/components/AddBlockModal.tsx`: Omitted tight inner scrollboxes for inline lists with `<= 16` channels (using `max-h-72 overflow-y-auto` only when `> 16`, while keeping floating glass `ConnectPopover` bounded at `max-h-60`).
  - `src/lib/pass39.test.ts`: Reconciled the pure-matte `BlockLightbox` stage class regex after Pass 58 removed `justify-center` from the scrollable stage without reducing prior coverage.

### Exact Verification Outputs (Pass 58)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **366 pass, 0 fail** across 55 files in `9.79s` (all 363 prior tests + 3 new tests in `src/lib/pass58.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

---

## 44. Pass 59 Update — Lean Are.na Profile Menu & Chrome De-Cluttering

### Commit Message
`refactor(nav): streamline profile menu to arena density and remove duplicate chrome`

### Root Causes Addressed
1. **Overstuffed Profile Popover (`TopBar.tsx`)**: Previously rendered 1 header + 13 items + 4 dividers on desktop (11 items on mobile), duplicating links already housed in Profile (`Following`), Settings (`Sync Settings`, `Are.na Connection`, `Splash Screen`, `Sync Bridge`, `Offline Vault`, `Pruned Files`), and burying `Add block` inside the avatar menu on desktop.
2. **Duplicate Chrome & Controls Across Workspaces**:
   - `ProfileWorkspace.tsx` duplicated `Following` in both the `Info` column and `View` rail and embedded a third 4-button theme picker inside `ProfileEditModal`.
   - `SearchWorkspace.tsx` rendered a second in-page search form + heavy black `Search` button on desktop even though desktop `TopBar` search is live-bound via `useChromeSearchBinding`.
   - `ChannelHeader.tsx` packed sync mode, last-synced date, and Auto-Prune shield into the resting subtitle even though they live cleanly inside `Edit Channel`.
   - `HomeWorkspace.tsx` used verbose `"Network (Other Users)"` copy in the inline feed filter row.

### Files Created / Modified
- **Created**:
  - `src/lib/pass59.test.ts`: 3 `node:test` suites verifying the lean Are.na-density profile menu (with desktop-only Notifications), unified portaled desktop `+` create popover (`Add block` / `New channel`), `/groups` placement in Settings and Following, removal of duplicate theme picker and `Info` Following link in `ProfileWorkspace`, hidden desktop Search form + borderless mobile bottom-hairline search input, calm `ChannelHeader` metadata line with subtle `↗` sync tooltip + foreign mirror read-only notice, and shortened `"Network"` feed filter label.
- **Modified**:
  - `src/components/TopBar.tsx`: Trimmed `renderProfileMenuItems` to Name + `@handle` header and 4–5 calm rows (`Profile`, desktop-only `Notifications`, `Settings`, `Cycle Theme`, `Sign out` / mobile guest `Sign in`), removed unused Vault overlay hooks/icons, and upgraded the desktop create control into a unified `+` trigger with a portaled `LiquidGlassSurface` popover (`Add block` / `New channel`) coordinated by `useExclusiveFloatingLayer` and `useClampedPopoverPosition`.
  - `src/components/settings/ArenaConnectionSection.tsx`, `src/components/FollowingWorkspace.tsx`: Added quiet `/groups` (`Are.na Groups`) links so collaborative groups remain one click away without bloating global profile chrome.
  - `src/components/ProfileWorkspace.tsx`: Removed the duplicate 4-button theme picker and `useTheme` from `ProfileEditModal` (replacing with a quiet `Appearance & Settings →` link to `/settings#appearance`) and rendered the `Info` column `Following` count as plain tabular text matching `Followers`.
  - `src/components/SearchWorkspace.tsx`: Hid the duplicate in-page search form on desktop (`min-[521px]:hidden`), removed the heavy black `Search` submit button, and restyled the mobile input as a clean borderless bottom-hairline input.
  - `src/components/ChannelHeader.tsx`: Calmed the resting metadata line to `Visibility · N blocks · Updated <date>`, retained the foreign mirror read-only attribution, and surfaced Are.na sync / prune-shield details via a subtle `↗` tooltip while keeping full controls inside `Edit Channel`.
  - `src/components/HomeWorkspace.tsx`: Shortened `"Network (Other Users)"` to `"Network"`.
  - `src/lib/pass32.test.ts`, `src/lib/pass35.test.ts`, `src/lib/pass36.test.ts`, `src/lib/pass50.test.ts`: Reconciled superseded static assertions for the lean profile menu, unified desktop `+` create menu, and `Appearance & Settings` link without reducing prior coverage.

### Exact Verification Outputs (Pass 59)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **369 pass, 0 fail** across 56 files in `10.11s` (all 366 prior tests + 3 new tests in `src/lib/pass59.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

---

## 45. Pass 60 Update — Full-App Are.na Aesthetic Cohesion, Radius Normalization & Quiet Extended Features

### Commit Message
`refactor(ui): unify archival radii, de-box tables and following views, and replace infrastructure jargon`

### Summary
- Unified `OfflineVaultWorkspace` onto shared `<BlockCard />` tiles, `--arena-radius-1` archival radii, and `QuietInfoPopover` SHA-256 verification.
- De-boxed `ChannelTableView`, `FollowingWorkspace`, and `SearchWorkspace` comments, normalized radii in `VaultOverlayProvider`, unified `ArenaOriginMark`, and removed infrastructure jargon from Bridge & Search surfaces.
- Added `src/lib/pass60.test.ts` (3 `node:test` suites), verified as part of the full 377/377 test run below.

---

## 46. Pass 61 Update — Unified Are.na Margins, Airy Settings, Stationary Crossfades, Native PDF.js Viewer, Hover-Copy Specs & Full-View Profiles/Connections

### Commit Message
`feat(ui+bridge): unify desktop margins, airy settings rail, pdfjs viewer, copyable specs, and full-view remote profiles & mirrored connections`

### Root Causes Addressed
1. **Inconsistent Outer Margins & Cramped Settings**: Compact and spacious density tiers previously shifted `--arena-page-px` differently from comfortable, causing desktop content margins to jump inward/outward, while Settings rows clipped controls (`NOW` badge on Twilight swatch, cramped `@handle` bar, narrow Autopilot channel column).
2. **Jerky Settings & Lightbox Transitions**: Settings tab changes scrolled aggressively and mounted/unmounted without overlapping single-cell opacity crossfades, and `BlockLightbox` stepping had no `<AnimatePresence>` exit fade.
3. **Inline PDF Viewer Reliability**: Iframe-only PDF framing failed on many remote/sandboxed PDFs and `.pdf` `Link` blocks never routed to the inline PDF viewer.
4. **Clipped Block Info Metadata**: Technical specs (especially ICC color profile, exposure, camera/lens, and source URLs) truncated off the 350px inspector rail with no quick inspect or copy workflow.
5. **Incomplete Profiles & Missing Mirrored Connections**: Clicking into external/remote users or channels detoured through `/bridge?q=` or showed empty shells without channel previews, remote blocks, or full remote channel backlinks.

### Files Created / Modified
- **Created**:
  - `src/components/CopyableSpecValue.tsx`: Portaled (`document.body`, `z-[85]`) monochrome Specular FX tooltip (`arena-spec-surface arena-spec-popover`) revealing full technical spec strings on hover/focus and copying to clipboard with inline `Copied` state on click.
  - `public/pdf.worker.min.mjs`: Self-hosted `pdfjs-dist` v5 worker for CSP-safe HiDPI PDF rendering.
  - `src/lib/pass61.test.ts`: 5 `node:test` suites covering unified outer margins & 220px/860px Settings layout, stationary opacity-only crossfades, PDF.js worker + CSP + `.pdf` Link routing, 400px inspector rail + `CopyableSpecValue`, and full-view profiles/channels/connections with zero `/bridge?q=` detours.
- **Modified**:
  - `src/app/globals.css`: Locked `--arena-page-px: clamp(20px, 2.2vw, 32px)` identically across `compact`, `comfortable`, and `spacious` densities; tuned airy grid spacing (`28px / 48px` comfortable); set Settings desktop layout to `220px minmax(0, 1fr)` with `.arena-settings-column` (`max-width: 860px`).
  - `src/components/settings/AppearanceSplashSection.tsx`, `src/components/settings/ArenaConnectionSection.tsx`, `src/components/settings/AutopilotChannelsSection.tsx`: Removed Twilight `NOW` text overlap, stacked controls cleanly with `whitespace-nowrap`, and widened the Autopilot channel column.
  - `src/lib/motion.ts`, `src/components/SettingsWorkspace.tsx`: Added `pointerEvents: "none"` on exiting Settings panels, wrapped tab panels in an overlapping CSS grid (`col-start-1 row-start-1`), and raised scroll-reset threshold to `window.scrollY > 120`.
  - `next.config.ts`, `src/lib/media-access.ts`, `src/components/viewers/InlinePdfViewer.tsx`: Added `worker-src 'self' blob:` and `frame-src 'self' blob: https:`, PDF-safe `object-src 'self'` CSP (no `sandbox`), and full `pdfjs-dist` v5 HiDPI canvas rendering with `Page X / N`, `75%–200%` zoom, `Document | Cover` toggle, and safe fallback.
  - `src/lib/types.ts`, `src/lib/arena-bridge-parser.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/arena-bridge.ts`: Preserved `blockCount` on `RemoteArenaChannelRef`, paginated remote block connections up to 3 pages (`per: 50`), always enabled `includeRemoteConnections: true` during channel sync, and added `remotePreviewToBlockSummary`, `hydrateRemoteChannelPreviews`, `inspectRemoteUserBlocks`, and `hydrateAndPersistRemoteBlockConnections`.
  - `src/app/api/users/[username]/route.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/blocks/[id]/route.ts`: Enabled full-view remote & merged synthetic profiles with channel previews and paginated remote blocks, live unmirrored remote channel browsing (`source: "arena_remote"`) while keeping private local channels fail-closed 404, and lazy persistence of remote block connections on mirrored blocks, cached discovery items, and arena permalinks.
  - `src/components/BlockLightbox.tsx`: Expanded default inspector rail to `400px` (`min: 300px`, `max: 560px`), wired `CopyableSpecValue` across metadata specs (`Source`, `Dimensions`, `Size`, `Color`, `Camera`, `Lens`, `Exposure`, `Captured`), routed `.pdf` `Link` blocks to `InlinePdfViewer`, added stationary `<AnimatePresence initial={false}>` crossfades for stepping, and unified local + remote Are.na connections as direct in-app visibility-bordered links for both local and discovery blocks.
  - `src/components/ProfileWorkspace.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`: Eliminated `/bridge?q=` detours, added live remote channel pagination and 1-click `Mirror channel` actions.
  - `src/lib/pass37.test.ts`, `src/lib/pass54.test.ts`, `src/lib/pass57.test.ts`: Reconciled static assertions for unified outer margins, spacious gap curve, and in-app profile/channel links without reducing prior coverage.

### Exact Verification Outputs (Pass 61)
- **TypeScript (`NODE_OPTIONS="--max-old-space-size=1536" ./node_modules/.bin/tsc --noEmit --incremental false`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **377 pass, 0 fail** across 58 files in `9.71s` (all prior tests + 3 tests in `src/lib/pass60.test.ts` + 5 new tests in `src/lib/pass61.test.ts`).
- **ESLint (`lint_applet` / `eslint .`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.









---

## Pass 62 — TopBar Spacing, Fluid Density Margins, Are.na Avatar & Bio Sync, Profile Social Lists + Toolchain & Container Reliability Hardening

### Root Causes Fixed
1. **TopBar Crowding & Asymmetric Padding**: Added explicit `gap-5` breathing room between `ArenaLogo` and `TopBarSearchBox` and switched Desktop `TopBar` to symmetric `px-[var(--arena-page-px)]` with fluid per-density outer margins (`compact: clamp(16px, 2.2vw, 32px)`, `comfortable: clamp(20px, 3vw, 48px)`, `spacious: clamp(24px, 4.2vw, 68px)`, mobile `<= 520px: 16px`).
2. **Are.na Avatar & Bio Sync**: Extracted `arenaAvatarUrl` and `arenaBio` defensively in `verifyArenaTokenLive()`, added `users.bio`, mirrored Are.na avatars to local content-addressed storage via SSRF-safe HTTPS fetch (`8s` timeout, `2MB` cap, raster MIME check, HTTPS fallback without clobbering local avatars) in `src/lib/arena-identity.ts` (zero `next/*`/`server-only` imports), and wired identity + social graph refresh across PAT connect, OAuth callback, pull sync, and Demo Mode.
3. **Owner Profile Avatar & Clickable Social Lists**: Enriched `user.isLocalOwner` in `GET /api/users/[username]` (cached + bounded live refresh for avatar, bio, following/follower counts), auto-hydrated empty snapshots once in `GET /api/arena/following`, rendered circular `44px` Profile header avatar and clickable Following/Followers counts & filter rail entries in `ProfileWorkspace.tsx`, and honored `?tab=followers` via `router.replace` in `FollowingWorkspace.tsx`.
4. **Permanent Container OOM, File-Read Timeout & Test Flake Fix**:
   - Container environment pre-populated `NODE_OPTIONS="--max-old-space-size=3072 ... --enable-source-maps"`, causing prior heap-cap guards to be skipped and bloating idle `next-server` to `1.41 GB` RSS on a `4 GB / 0 swap` tmpfs container. Added `scripts/task-lock.mjs` (`applyHeapCap` + OS temp lockfile mutex with stale-PID recovery) so `run-next-dev.mjs` (`512 MB`), `run-eslint.mjs` (`512 MB`), and `run-next-build.mjs` (`tsc 1024 MB` -> `next build 1280 MB`) enforce real heap ceilings and serialize concurrent `lint` + `build` runs (slashing idle `next-server` RSS from `1,410 MB` to `240 MB` and raising free RAM to `~2.95 GB`).
   - Added `public/**` (excluding the `1.3 MB` minified `public/pdf.worker.min.mjs` bundle), `.tmp-*/**`, `gif-key/**`, `coverage/**`, and `.aistudio/**` to `eslint.config.mjs`, disabled dead-weight Webpack pack caching under `DISABLE_HMR` dev mode + added lean `onDemandEntries` in `next.config.ts`, set `tsconfig.json` `incremental: false`, and removed legacy `.eslintrc.json`, stale `tsconfig.tsbuildinfo`, and stray `gif-key/`.
   - Replaced slow `npx --no-install esbuild` subprocess spawns in `src/lib/docker-ci.test.ts` and `src/lib/pass29.test.ts` with direct programmatic `esbuild` API calls + explicit `20s` timeouts, and replaced the brittle `public/assets/aistudio/pass_*.md` disk-scan failure in `pass29.test.ts` with strict `.dockerignore` + `.gitignore` packaging boundary assertions so attached AI Studio pass prompts never break local test runs.

### Files Created / Modified
- **Created**:
  - `scripts/task-lock.mjs`: Shared `applyHeapCap()` (replacing host `--max-old-space-size` and stripping `--enable-source-maps` while preserving container preload flags) and cross-process `withTaskLock()` mutex in `os.tmpdir()`.
  - `scripts/run-eslint.mjs`: Heap-capped (`512 MB`), lock-serialized ESLint runner.
  - `src/lib/pass62.test.ts`: 7 `node:test` cases covering TopBar spacing, fluid density margins, avatar/bio extraction & mirroring, worker isolation, owner social enrichment, Profile/Following UI links, and Demo Mode parity.
  - `src/lib/tooling-reliability.test.ts`: 3 `node:test` cases covering `applyHeapCap()`, `eslint.config.mjs` `public/**` exclusion, and `task-lock` + `DISABLE_HMR` dev cache trim.
- **Deleted**:
  - `.eslintrc.json`, `tsconfig.tsbuildinfo`, stray `gif-key/`.
- **Modified**:
  - `src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/arena-oauth.ts`, `src/lib/arena-identity.ts`, `src/lib/sync-engine.ts`, `src/app/api/auth/arena/pat/route.ts`, `src/app/api/auth/arena/callback/route.ts`, `src/app/api/users/[username]/route.ts`, `src/app/api/arena/following/route.ts`, `src/lib/demo-arena-cred.ts`, `src/lib/demo-store.ts`.
  - `src/app/globals.css`, `src/components/TopBar.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`.
  - `package.json`, `eslint.config.mjs`, `next.config.ts`, `tsconfig.json`, `.gitignore`, `.dockerignore`, `scripts/run-next-dev.mjs`, `scripts/run-next-build.mjs`.
  - `src/lib/docker-ci.test.ts`, `src/lib/pass29.test.ts`, `src/lib/pass37.test.ts`, `src/lib/pass50.test.ts`, `src/lib/pass55.test.ts`, `src/lib/pass57.test.ts`, `src/lib/pass59.test.ts`, `src/lib/pass61.test.ts`.

### Exact Verification Outputs (Pass 62 + Reliability Hardening)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Node 22 CI Audit (`node --test src/lib/docker-ci.test.ts`)**: `5 pass, 0 fail`.
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **387 pass, 0 fail** across 60 files in `7.86s` (including `pass62.test.ts` and `tooling-reliability.test.ts`).
- **ESLint (`lint_applet` / `npm run lint` in parallel with `compile_applet`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build` in parallel with `lint_applet`)**: `Build succeeded - the applet is compiled` (`0 errors`, `~2.95 GB` free RAM, zero OOMs).
- **Unresolved Items**: None.

---

## Pass 63 — Token-Only Read/Write Are.na Login Flow & Self-Hosted Are.na OAuth 2.0

### Root Causes Fixed
1. **Manual Username/Password Onboarding Friction**: Replaced the username/password form as the primary UI on `/login` (`src/components/LoginWorkspace.tsx`) with a 1-step **Sign in with Are.na** Read & Write Personal Access Token flow (with show/hide toggle, direct Are.na PAT link, `READ_ONLY_TOKEN` inline prompt + `"Continue read-only anyway"` fallback, and legacy local password sign-in tucked inside a collapsed `<details>` disclosure). Simplified `/setup` (`src/components/SetupWorkspace.tsx`) to default directly to the Are.na token/OAuth connection step without forcing a manual local account creation Step 1.
2. **Owner Bootstrapping & Token-Login Route**: Added worker-safe `bootstrapOwnerFromArenaIdentity()` (`src/lib/arena-auth-bootstrap.ts`) to look up by `arenaUserId`, claim an existing `isLocalOwner` row, or create a new admin owner with a high-entropy `scrypt` password hash, mirror exact `@username`/display name/local avatar/bio via `syncLocalUserWithArenaIdentity()`, store AES-256-GCM encrypted credentials, upgrade owned pull-mirror channels to bidirectional when write scope is available, and trigger non-blocking social graph sync. Added `POST /api/auth/arena/token-login` (`src/app/api/auth/arena/token-login/route.ts`) with CSRF origin enforcement, write-scope default (`READ_ONLY_TOKEN`), session cookie issuance, and full Demo Mode (`.loc-al-demo/`) parity.
3. **Unauthenticated Self-Hosted Are.na OAuth 2.0 & Documentation**: Updated `PendingArenaOAuthState.userId` to `string | null`, respected `process.env.PORT` in `getOAuthBaseUrl()` fallback, removed the `401` session gate in `GET /api/auth/arena/start`, bootstrapped the owner + issued the session cookie + emitted `signedIn: true` in `GET /api/auth/arena/callback` when `pending.userId === null`, exposed `capabilities.oauthRedirectUri` on `GET /api/auth/me` (and `POST /api/auth/login`), updated `.env.example`, and added pure-ASCII `docs/ARENA_SELF_HOSTED_AUTH.md`.

### Files Created / Modified
- **Created**:
  - `src/lib/arena-auth-bootstrap.ts`
  - `src/app/api/auth/arena/token-login/route.ts`
  - `docs/ARENA_SELF_HOSTED_AUTH.md`
  - `src/lib/pass63.test.ts` (5 `node:test` cases)
- **Modified**:
  - `src/lib/types.ts`, `src/lib/arena-oauth.ts`, `src/app/api/auth/arena/start/route.ts`, `src/app/api/auth/arena/callback/route.ts`, `src/app/api/auth/me/route.ts`, `src/app/api/auth/login/route.ts`
  - `src/components/LoginWorkspace.tsx`, `src/components/SetupWorkspace.tsx`
  - `.env.example`, `HANDOFF.md`

### Exact Verification Outputs (Pass 63)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **392 pass, 0 fail** across 61 files in `7.52s` (all prior tests + 5 new tests in `src/lib/pass63.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 64 — Minimal Are.na-Mirrored Settings Cleanup, Profile Sync Refresh & Dev Headroom

### Root Causes Fixed
1. **One-Click Live Are.na Profile Refresh (`POST /api/auth/arena/refresh-profile`)**: Added `src/app/api/auth/arena/refresh-profile/route.ts` enforcing `isAllowedCookieOrigin(request)` (`403` cross-origin) and session authentication (`401`), loading the stored encrypted Are.na token (PostgreSQL `arenaCredentials` via `decryptSecret` or Demo Mode via `getDemoArenaAccessToken()`), verifying live against `/v3/me` (`verifyArenaTokenLive`), mirroring updated handle/display name/avatar/bio locally (`syncLocalUserWithArenaIdentity` / `syncDemoUserWithArenaIdentity`), running bounded `syncArenaSocialGraph()`, updating `lastVerifiedAt`/`arenaUsername`/`arenaTier`, and returning `{ user, arenaConnection, socialCounts, refreshedAt }`. Extended `UserSummary` (`src/lib/types.ts`, `src/lib/auth.ts`, `src/lib/demo-store.ts`) with optional `bio` so the mirrored card renders the synced bio snippet.
2. **4-Section Settings Consolidation & Legacy Deep-Link Mapping**: Consolidated `SETTINGS_NAV_GROUPS` (`src/components/settings/settings-types.ts`) from 7 items across 4 groups down to 4 calm sections in a single group: `account` (`Account & Are.na`), `appearance` (`Appearance`), `sync` (`Sync & Storage` with `Autopilot`, `Auto-Prune`, and `Discovery Cache` sub-tabs), and `archive` (`Archive`). Updated `resolveSettingsSectionTarget()` in `src/components/SettingsWorkspace.tsx` to map all legacy `?section=`, `?tab=`, and `#hash` params (`general`, `profile`, `arena-connection`, `appearance`, `autopilot`, `auto-prune`, `discovery-cache`, `system`) cleanly onto the 4 sections and pre-select the matching Sync sub-tab. Moved Sign out exclusively into `Account & Are.na` and streamlined `src/components/settings/SystemArchiveSection.tsx`.
3. **Mirrored Are.na Identity Card & Profile Header Cleanup**: Replaced manual Display Name, Username, and Avatar URL inputs in `src/components/settings/GeneralProfileSection.tsx` with a quiet matte Are.na-mirrored identity card (`h-11 w-11` avatar, display name, `@username`, bio snippet, `Mirrored from Are.na` metadata, **"Sync from Are.na"** live refresh with inline `"Synced just now"` confirmation, **"Edit on Are.na"** link to `https://www.are.na/settings`, and profile/following footer links) whenever Are.na is connected, retaining only a minimal Display Name input for local-only users. Updated `src/components/ProfileWorkspace.tsx` to suppress the local `Edit Profile` modal trigger when viewing own profile with Are.na connected, showing a borderless **`Edit on Are.na`** link and compact **`Sync profile from Are.na`** refresh button instead.
4. **Preview Dev Server Headroom**: Raised `scripts/run-next-dev.mjs` V8 heap cap from `512` MB to `768` MB for reliable cold-start route compilation.

### Files Created / Modified
- **Created**:
  - `src/app/api/auth/arena/refresh-profile/route.ts`
  - `src/lib/pass64.test.ts` (5 `node:test` cases)
- **Modified**:
  - `src/lib/types.ts`, `src/lib/auth.ts`, `src/lib/demo-store.ts`, `src/lib/demo-arena-cred.ts`
  - `src/components/settings/settings-types.ts`, `src/components/settings/GeneralProfileSection.tsx`, `src/components/settings/SystemArchiveSection.tsx`, `src/components/SettingsWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`
  - `scripts/run-next-dev.mjs`
  - `src/lib/pass31.test.ts`, `src/lib/pass33.test.ts`, `src/lib/pass40.test.ts`, `src/lib/tooling-reliability.test.ts`, `HANDOFF.md`

### Exact Verification Outputs (Pass 64)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **397 pass, 0 fail** across 62 files in `7.78s` (all prior tests + 5 new tests in `src/lib/pass64.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 65 — Frosted Blur-Up Progressive Media Loader & Single-Pass Sharp LQIP

### Root Causes Fixed
1. **Single-Pass Sharp 24px WebP LQIP & Persistence**: Added `blur_data_url` (`text`) to `blocks` and `discovery_items` in `src/db/schema.ts` with idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migrations in `src/db/migrate.ts`. Exported worker-safe `generateBlurDataUrl(pipeline)` in `src/lib/storage.ts` and wired it into `generatePreviewAndSpecs` in parallel with thumbnail generation (including static frame-0 `blurDataUrl` for animated GIF/WebP while keeping `thumbFilePath = null` so animated media continues playing in grids). Propagated `blurDataUrl` across uploads (`/api/blocks`, `/api/blocks/upload`), URL scraping (`src/lib/scraper.ts`), discovery thumbnail caching (`src/lib/cache-budget.ts`, `src/lib/discovery-arena.ts`, `src/lib/discovery-miniflux.ts`), media healing (`src/lib/media-heal.ts`), Are.na bridge/sync mirroring (`src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`), serializers, all block/channel/feed/search/profile API routes, and Demo Mode (`src/lib/demo-store.ts`).
2. **Unmirrored Remote Low-Res Fallback**: Preserved `image.small.src` and `image.square.src` on `BridgeRemoteBlockPreview`, `BlockSummary`, and `arenaSnapshotJson` snapshots, and extended `resolveBlockPresentation` (`src/lib/block-media.ts`) with `lowResPreviewUrl` (preferring inline `blurDataUrl`, falling back to safe HTTPS `square`/`small` preview URLs when distinct from `previewImageUrl`).
3. **Frosted Blur-Up `<ProgressiveBlockImage>` & Zero-Flash Cache Bypass**: Built `src/components/ProgressiveBlockImage.tsx` with a bounded 800-entry decoded-URL LRU `Set` and `useLayoutEffect` check (`img.complete && img.naturalWidth > 0`) to render cached images instantaneously with zero re-fade flash. Uncached images display a frame-0 frosted blurred backdrop (`blur-[14px]`, `bg-arena-surface/40`) and cross-fade strictly via stationary opacity (`180ms` image in / `220ms` blur out, `cubic-bezier(0.2,0,0,1)`, `motion-reduce:transition-none`, zero `scale`/`translate`/pulse), unmounting the blur layer after fade. Wired `<ProgressiveBlockImage>` into `BlockCard.tsx`, `HomeWorkspace.tsx`, and `DiscoveryFeedPanel.tsx`, and raised above-the-fold `priority` eager loading to `< 12` across `ChannelWorkspace.tsx`, `HomeWorkspace.tsx`, and `DiscoveryFeedPanel.tsx`.
4. **RFC 9110 Multi-Value & Weak `If-None-Match` Support**: Exported `matchesIfNoneMatch(headerValue, etag)` in `src/lib/media-access.ts` (supporting `*`, comma-separated lists, and `W/` weak tags) and wired it into both ETag checks in `src/app/api/media/[...key]/route.ts`.

### Files Created / Modified
- **Created**:
  - `src/components/ProgressiveBlockImage.tsx`
  - `src/lib/pass65.test.ts` (6 `node:test` cases)
- **Modified**:
  - `src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/types.ts`, `src/lib/serializers.ts`, `src/lib/storage.ts`, `src/lib/media-access.ts`, `src/lib/block-media.ts`, `src/lib/scraper.ts`, `src/lib/cache-budget.ts`, `src/lib/discovery-arena.ts`, `src/lib/discovery-miniflux.ts`, `src/lib/media-heal.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`, `src/lib/demo-store.ts`
  - `src/app/api/media/[...key]/route.ts`, `src/app/api/blocks/route.ts`, `src/app/api/blocks/upload/route.ts`, `src/app/api/blocks/[id]/route.ts`, `src/app/api/discovery/connect/route.ts`, `src/app/api/channels/route.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/feed/route.ts`, `src/app/api/feed/discovery/route.ts`, `src/app/api/search/route.ts`, `src/app/api/users/[username]/route.ts`
  - `src/components/BlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/ChannelWorkspace.tsx`
  - `src/lib/pass25.test.ts` (allowlisted `ProgressiveBlockImage` encapsulation update), `HANDOFF.md`

### Exact Verification Outputs (Pass 65)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **403 pass, 0 fail** across 63 files in `7.92s` (all prior tests + 6 new tests in `src/lib/pass65.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `NODE_ENV=production npm run build`)**: Exit code `0`, `Compiled successfully`, `Generating static pages (26/26)` (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 66 — Redis L1/L2 SWR Cache, Single-Flight Coalescing & Zero-Waterfall Speed

### Root Causes Fixed
1. **Shared Lazy Redis Singleton (`src/lib/redis.ts`)**: Created worker-safe, framework-free `getSharedRedisClient()` using a `globalThis` singleton (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`, `connectTimeout: 1500`) with a 30-second offline circuit breaker that returns `null` cleanly whenever `REDIS_URL` is unset or Redis is unreachable (full Demo Mode / AI Studio Preview parity).
2. **Scope-Partitioned L1+L2 SWR Cache & Single-Flight Coalescing (`src/lib/arena-http-cache.ts`, `src/lib/arena-v3-client.ts`)**: Added L2 Redis backing keyed by `arena:v3:${scope}:GET:${canonicalUrl}` (`{ statusCode, etag, bodyJson, cachedAt, staleAt, expiresAt }`), L1-first lookup with Redis L2 + PostgreSQL L3 layering, `SCAN`-based prefix invalidation on writes, endpoint-pattern SWR TTL policies (`users` 5m/24h, `channels` 2m/1h, `me/feed` 60s/10m, `search` 2m/15m), per-store single-flight `inflightMap` coalescing with materialized replayable responses, and enabled fresh (`HIT`) + stale-while-revalidate (`STALE` + background `If-None-Match`) caching for both guest and authenticated scopes (backing `/api/arena/feed` automatically).
3. **Eliminated Blocking API Waterfalls & Added 5 Composite PG Indexes**:
   - `src/app/api/users/[username]/route.ts`: Returned local owner profile + cached `arena_social_connections` counts immediately, deferred stale identity/avatar refresh and `syncArenaSocialGraph` into Next.js `after()`, capped remote `hydrateRemoteChannelPreviews` to `maxChannels: 6`, and tightened `REMOTE_PROFILE_TIMEOUT_MS` to `6_000ms`.
   - `src/lib/arena-bridge-core.ts`: Parallelized `channels.get` + `channels.contents` (for string slugs) and `users.get` + `users.contents` via `Promise.all`.
   - `src/app/api/channels/[slug]/route.ts`: Lowered `REMOTE_CHANNEL_TIMEOUT_MS` to `6_000ms`.
   - `src/app/api/feed/discovery/route.ts`: Replaced full `arenaSnapshotJson` projection with lightweight SQL JSONB thumbnail/attachment extraction, computed inline connection counts once (dropping duplicate `GROUP BY` query), and deferred impression `UPDATE`s into `after()`.
   - `src/app/api/feed/discovery/load-more/route.ts`: Read `arenaUserId`/`arenaUsername` from the local credential row or ran `me.get()` and `me.feed()` in parallel via `Promise.all`.
   - `src/db/schema.ts` & `src/db/migrate.ts`: Added all 5 composite indexes (`connections_channel_connected_idx`, `blocks_author_type_created_idx`, `blocks_author_type_updated_idx`, `channels_owner_visibility_updated_idx`, `discovery_items_source_conn_pub_idx`) declaratively and idempotently.
4. **CDN Preconnects, Persistent Session Route Cache & Non-Blanking Workspaces**:
   - `src/app/layout.tsx`: Added `<link rel="preconnect">` / `<link rel="dns-prefetch">` for `d2w9rnfcy7mm78.cloudfront.net` and `<link rel="preconnect">` for `images.are.na`.
   - `src/lib/route-cache.ts`: Persisted up to 24 small hot read-route entries under `sessionStorage["loc_al_rc_v1"]` with SSR/quota `try/catch` guards and strict `/api/auth` exclusion.
   - `src/components/ChannelWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/BlockCard.tsx`: Synchronized cache hits without `queueMicrotask` lag, kept existing content softly dimmed (`opacity-65 transition-opacity`) on sort/tab switches with zero blank flashes, and wired `createRoutePrefetchHandlers` onto linked channel cards inside `ChannelWorkspace`.

### Files Created / Modified
- **Created**:
  - `src/lib/redis.ts`
  - `src/lib/pass66.test.ts` (5 `node:test` cases)
- **Modified**:
  - `src/lib/arena-http-cache.ts`, `src/lib/arena-v3-client.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/route-cache.ts`
  - `src/db/schema.ts`, `src/db/migrate.ts`
  - `src/app/layout.tsx`, `src/app/api/users/[username]/route.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/feed/discovery/route.ts`, `src/app/api/feed/discovery/load-more/route.ts`
  - `src/components/BlockCard.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`
  - `src/lib/pass9.test.ts`, `src/lib/pass35.test.ts` (allowlisted superseded assertions), `HANDOFF.md`

### Exact Verification Outputs (Pass 66)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **408 pass, 0 fail** across 64 files in `7.71s` (all prior tests + 5 new tests in `src/lib/pass66.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 67 — True Are.na Scale: 315px Grid Rhythm, Confident TopBar & Typography Floor Lift

### Root Causes Fixed
1. **315px Desktop Square Grid Rhythm (`src/app/globals.css`)**:
   - Raised `:root` / `comfortable` density to `--arena-grid-min-col: 315px`, `--arena-grid-gap-x: 24px`, `--arena-grid-gap-y: 44px` (matching Are.na's 315px square tile scale and `HomeWorkspace` feed cards).
   - Scaled `[data-density="compact"]` to `225px` (`18px` / `30px` gaps) and `[data-density="spacious"]` to `355px` (`34px` / `60px` gaps).
   - Synced `.arena-block-cell` `contain-intrinsic-size` fallback to `auto var(--arena-grid-min-col, 315px)`.
   - Preserved `@media (max-width: 520px)` 2-column mobile floors (`155px` / `145px` / `165px`), fluid per-density `--arena-page-px` from Pass 62, and safe-area dock bottom padding.
2. **Confident 58px Pure Matte TopBar (`src/components/TopBar.tsx`, `src/components/BlockLightbox.tsx`)**:
   - Lifted desktop fixed header and matching layout spacer from `h-[55px]` to `h-[58px]` (pure matte Tier-0 `bg-arena-bg`, symmetric `px-[var(--arena-page-px)]`, `gap-5` logo-to-search gap) and aligned standalone `BlockLightbox` desktop height to `calc(100dvh-58px)`.
   - Scaled `ArenaLogo` to `size={22}`, widened `TopBarSearchBox` to `max-w-xl` with `h-9 text-[15px]` hover/focus surface tinting, bumped `+` create button and avatar orb to `h-8 w-8` (`32px`) with `h-4 w-4` icons / `text-xs` initials, bumped guest `Sign in` link to `text-[13px]`, and lifted Search, Create, and Profile popover typography (`13px` primary items, `12px` sub-labels, `11px` section headers).
3. **Editorial Typography Floor Lift Across Rails, Headers & Prose**:
   - `src/components/ArenaFilterRail.tsx`: Raised desktop headers and counts to `text-xs` (zero `text-[11px]`), desktop options to `text-[13px] leading-6`, and mobile pills to `h-9 text-[13px]` with `text-xs` counts.
   - `src/components/ChannelHeader.tsx`: Raised metadata line to `text-[13px]` and action triggers (`Mirror channel`, `Are.na`, `Connect Channel`, `Edit`, `Manage`) to `h-9 px-3.5 text-[13px]`.
   - `src/components/ProfileWorkspace.tsx`: Raised profile avatar to `h-12 w-12` (`48px`), `@username` handle to `text-sm`, Info column to `text-[13px] leading-6`, and profile header links/buttons to `text-[13px]` (`h-9`).
   - `src/components/FollowingWorkspace.tsx`: Matched Profile/Channel H1 scale (`text-2xl md:text-4xl`), lifted handle to `text-sm`, back link to `text-[13px]`, and header buttons to `h-9 px-3.5 text-[13px]`.
   - `src/components/HomeWorkspace.tsx`: Scaled breadcrumb heading to `text-[1.75rem] md:text-[2rem]` and feed source filter to `text-sm`.
   - `src/components/MarkdownProse.tsx` & `src/components/BlockLightbox.tsx`: Raised `compact` Markdown prose from `text-xs` (`12px`) to `text-sm` (`14px`) and non-compact to `text-[0.9375rem]` (`15px`), and removed `compact` from Lightbox `displayDescription` so descriptions read at full `15px` editorial size.
4. **ESLint Heap Reliability (`scripts/run-eslint.mjs`)**: Raised serialized `lint` task heap cap from `512` MB to `768` MB to accommodate 65+ test files cleanly without OOM.

### Files Created / Modified
- **Created**:
  - `src/lib/pass67.test.ts` (4 `node:test` cases)
- **Modified**:
  - `src/app/globals.css`, `src/components/TopBar.tsx`, `src/components/ArenaFilterRail.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/MarkdownProse.tsx`, `src/components/BlockLightbox.tsx`
  - `scripts/run-eslint.mjs`
  - Allowlisted superseded legacy test assertions: `src/lib/pass25.test.ts`, `src/lib/pass33.test.ts`, `src/lib/pass37.test.ts`, `src/lib/pass38.test.ts`, `src/lib/pass48.test.ts`, `src/lib/pass58.test.ts`, `src/lib/pass61.test.ts`, `src/lib/pass62.test.ts`
  - `HANDOFF.md`

### Exact Verification Outputs (Pass 67)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **412 pass, 0 fail** across 65 files in `8.27s` (all prior tests + 4 new tests in `src/lib/pass67.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 68 — Unified Are.na Channel Cards, Block Captions & Lightbox Editorial Polish (including Pass 67 Full-Page Scale Audit)

### Root Causes Fixed
1. **Pass 67 Full-Page Scale Audit Closures**:
   - `src/app/globals.css`: Adjusted `.arena-settings-rail` `top` and `.arena-settings-section` `scroll-margin-top` from `72px` to `76px` for clean breathing clearance beneath the `58px` desktop TopBar.
   - `src/components/HomeWorkspace.tsx`: Replaced hardcoded `w-[315px]` on horizontal feed cards (`FeedLocalBlockCard` and `FeedArenaBlockCard`) with `w-[var(--arena-grid-min-col,315px)]` so Feed rows honor Compact (`225px`), Comfortable (`315px`), and Spacious (`355px`) user density preferences.
   - `src/components/DiscoveryFeedPanel.tsx`: Lifted desktop/mobile `"Include my blocks"` and `"Cache settings"` controls to `text-[13px]` (and checkbox to `h-3.5 w-3.5`) and empty-state buttons to `h-9 px-3.5 text-[13px]`.
   - `src/components/SearchWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`: Aligned page H1 scale to `md:text-4xl`, secondary inputs/triggers to `h-9 text-[13px] rounded-[var(--arena-radius-1)]`, and mobile search input to `text-[15px]`.
2. **Unified Square Channel Tile (`src/components/ArenaChannelTile.tsx`)**:
   - Created `React.memo`-wrapped `<ArenaChannelTile>` rendering Are.na's pure matte `bg-arena-bg` square (`aspect-square`, `p-6`, `rounded-[var(--arena-radius-1)]`) with crisp `1px` visibility-colored borders (`border-arena-open-border`, `border-arena-closed-border`, `border-arena-private-border`) that darken on `hover`/`group-hover` (`border-arena-open-fg` / `border-arena-fg-secondary` / `border-arena-private-fg`), centered `text-[19px] min-[521px]:text-[21px]` title, `by {ownerLabel}`, `{blockCount} block(s)`, optional `subtitle`, optional `href` + hover `prefetchHandlers`, and zero `"Open channel"` CTA noise.
   - Adopted `<ArenaChannelTile>` across `src/components/BlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, and `src/components/DiscoveryFeedPanel.tsx`, removing inconsistent tinted `VISIBILITY_SURFACE` backgrounds and `"Open channel →"` footers.
3. **Unified Block Captions, Inner Cards & Profile Channel Rows**:
   - `src/components/BlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`: Standardized below-tile caption footers to `mt-[10px] min-h-[36px]`, `text-[13px] font-normal text-arena-fg-secondary transition-colors group-hover:text-arena-fg`, and `text-xs` secondary metadata; upgraded Text/Link/Attachment/Media inner cards to `p-6` padding with `text-sm font-medium` titles, `text-[13px]` excerpts, `text-xs` footers, and `text-[11px]` Attachment format micro-badges.
   - `src/components/ProfileWorkspace.tsx`: Standardized horizontal channel row borders with visibility-matched hover darkening (`hover:border-arena-open-fg` / `hover:border-arena-fg-secondary` / `hover:border-arena-private-fg`), lifted channel row titles to `text-[19px]`, and replaced remaining hardcoded `rounded-[3px]` tokens with `rounded-[var(--arena-radius-1)]`.
4. **BlockLightbox Editorial Polish (`src/components/BlockLightbox.tsx`)**:
   - Reordered `<dl>` metadata into content-first editorial order: **By** -> **Added** -> **Modified** -> **Mirrored** -> **Source** -> **Dimensions** -> **Size** -> EXIF specs -> **Are.na** -> **Status** -> **Block ID** at the very bottom as quiet secondary `text-xs` metadata.
   - Lifted primary `<dl>` metadata rows from `text-[0.78125rem]` / `text-[0.72rem]` to `text-[13px] leading-6`.
   - Scaled all 3 connection row templates (`block.connections`, `dedupedRemoteChannels`, `discRemoteChannels`) from `h-[42px] text-xs` to `h-[46px] text-[13px]` (preserving `max-[520px]:h-[50px]`) with `text-xs` block counts.
   - Lifted `Connections` / `Comments` tab buttons to `text-[13px]`, count badges & attachment chip from `text-[10px]` to `text-[11px]` (zero `text-[10px]` remaining), and comment author/date headers & local-master notes from `text-[11px]` to `text-xs`.

### Files Created / Modified
- **Created**:
  - `src/components/ArenaChannelTile.tsx`
  - `src/lib/pass68.test.ts` (4 `node:test` cases)
- **Modified**:
  - `src/app/globals.css`, `src/components/BlockCard.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/BlockLightbox.tsx`
  - `src/components/SearchWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`
  - `src/lib/pass67.test.ts` (+1 audit case), allowlisted superseded assertions in `src/lib/pass57.test.ts` and `src/lib/pass60.test.ts`, `HANDOFF.md`

### Exact Verification Outputs (Pass 68)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **417 pass, 0 fail** across 66 files in `7.97s` (all prior tests + 1 Pass 67 audit test + 4 new tests in `src/lib/pass68.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).
- **Unresolved Items**: None.

### Pass 68 Extension — Remaining Channel Cards & Global Radius Token Standardization
- **Channel Card Unification Across Remaining Views**:
  - `src/components/OfflineVaultWorkspace.tsx`: Replaced legacy 3-column `VISIBILITY_SURFACE` tinted cards and mini thumbnail strips with `<ArenaChannelTile>` inside `.arena-block-grid`, preserving `formatSyncModeLabel(ch.bridgeSyncMode)` in the quiet subtitle slot and hoisted hover `prefetchHandlers`.
  - `src/components/SearchWorkspace.tsx`: Replaced legacy 3-column rectangular channel cards with `<ArenaChannelTile>` inside `.arena-block-grid` so Matching Channels match the exact square rhythm of Matching Blocks directly below.
  - `src/components/GroupDetailWorkspace.tsx`: Replaced legacy rectangular group channel cards and redundant `"Open channel"` links with `<ArenaChannelTile>` inside `.arena-block-grid`, keeping the interactive `"Mirror Locally"` trigger cleanly anchored in the unified `mt-[10px] min-h-[36px]` below-tile footer slot.
- **Global Archival Radius Token Sweep**:
  - Replaced all 105 remaining hardcoded `rounded-[3px]` utilities across `src/app/{error,global-error,not-found}.tsx` and `src/components/{AddBlockCard,AddBlockModal,ArenaFilterRail,BridgeConnectPopover,ChannelWorkspace,DesignSystemSpecimen,GroupDetailWorkspace,GroupsWorkspace,GuestAuthPromptModal,MarkdownProse,NewChannelModal,NotificationsWorkspace,PresentationMode}.tsx` with `rounded-[var(--arena-radius-1)]`.
- **Tests**:
  - Expanded `src/lib/pass68.test.ts` (+1 test case asserting `<ArenaChannelTile>` adoption in `OfflineVaultWorkspace`, `SearchWorkspace`, and `GroupDetailWorkspace`, zero `VISIBILITY_SURFACE` in `OfflineVaultWorkspace`, and zero hardcoded `rounded-[3px]` across all of `src/app` and `src/components`).
  - Updated 2 allowlisted legacy assertions (`src/lib/pass46.test.ts` Search channel card check and `src/lib/pass67.test.ts` `ArenaFilterRail` radius check).
- **Exact Verification Outputs (Pass 68 Extension)**:
  - **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
  - **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **418 pass, 0 fail** across 66 files in `7.51s`.
  - **ESLint (`lint_applet` / `npm run lint`)**: `Linting completed successfully` (`0 errors, 0 warnings`).
  - **Production Build (`compile_applet` / `npm run build`)**: `Build succeeded - the applet is compiled` (`0 errors`).

---

## Pass 71 — Smooth View Sliders, Inline Slide-Down Nested Options, Unified Profile & Fluid Transitions

### Summary of Changes
1. **Calibrated Stationary Opacity Motion & Reusable Transition Primitives**:
   - `src/lib/motion.ts`: Recalibrated stationary opacity-only motion tokens from snappy 80–140ms cuts to calm, natural deceleration (`FADE_EASE = [0.22, 1, 0.36, 1]`, `FADE_INSTANT = 0.14s`, `FADE_FAST = 0.19s`, `FADE_SURFACE = 0.22s`, `FADE_EXIT = 0.16s`), updated exit transitions on `lightboxCrossfadeVariants` and `settingsPanelVariants`, and added `viewCrossfadeVariants` and `bannerPresenceVariants`.
   - `src/components/SmoothTransitions.tsx` (NEW): Added `SmoothCollapse` (stateless CSS `grid-template-rows: 0fr <-> 1fr` + opacity reveal), `SmoothBanner` (clean enter/exit for status and error notices), `SmoothViewStage` (overlapping non-blocking cross-fade using `useIsPresent()` + gentle `opacity-65` dimmed refresh without blanking), and `syncUrlInPlace` (instant `history.pushState`/`replaceState` without Next.js route teardown).
2. **Upgraded `ArenaFilterRail` (`src/components/ArenaFilterRail.tsx`)**:
   - Replaced jumping active dots with a GPU-composited gliding active indicator (`translate3d` measured via `useLayoutEffect` + `ResizeObserver` with zero extra React renders).
   - Added inline slide-down `subOptions` (`DesktopSubRail` with its own gliding 4px mini indicator dot + responsive mobile slide-down sub-pill row via `SmoothCollapse`), `onPrefetch` hover/focus hooks, and `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` keyboard navigation.
3. **Unified Profile & Following Experience**:
   - `src/app/[username]/following/page.tsx`: Mounts `<ProfileWorkspace initialTab="following" />` directly so visiting `/[username]/following` or `/[username]/following?tab=followers` opens smoothly inside the unified profile view.
   - `src/components/FollowingWorkspace.tsx`: Added `embedded`, `controlledRelation`, `controlledType`, and `onCountsLoaded` props, SWR `route-cache.ts` caching with hover prefetching, `SmoothBanner`, and non-blanking `SmoothViewStage`.
   - `src/components/ProfileWorkspace.tsx`: Nested `Visibility` (`All`/`Open`/`Closed`/`Private`) inline under `Channels` and `Type` (`All`/`Users`/`Channels`/`Groups`) inline under `Following`; hosted `Following` and `Followers` in-place via `SmoothViewStage`, smoothly collapsed `Order`/`Origin` rails on social tabs via `SmoothCollapse`, and wired Info-column `Following`/`Followers` links for instant in-place switching while preserving deep-link `href`s.
4. **App-Wide Lagless Switching, Inline Nested Options & SWR Caching**:
   - `src/lib/route-cache.ts`: Expanded hot-route `sessionStorage` persistence to `/api/arena/following`, `/api/arena/groups`, and `/api/search?` (keeping `/api/auth*` and `/api/arena/notifications*` strictly out of storage) and added `followingRouteKey`, `groupDetailRouteKey`, `searchRouteKey`, and `notificationsRouteKey`.
   - `src/components/HomeWorkspace.tsx` & `src/components/DiscoveryFeedPanel.tsx`: Instant optimistic state + `syncUrlInPlace` + `popstate`, removed destructive `key` remount on `<DiscoveryFeedPanel />`, added `SmoothBanner` and `SmoothViewStage`.
   - `src/components/ChannelHeader.tsx` & `src/components/ChannelWorkspace.tsx`: Nested `Sort` (`Position`/`Newest`/`Oldest`) inline under `Grid` inside the `View` rail; wrapped Grid/Table switching in `SmoothViewStage` with non-blanking dimmed refresh.
   - `src/components/SearchWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/SettingsWorkspace.tsx`: Upgraded all view/filter bars to `ArenaFilterRail` (including inline `All`/`Channels`/`Blocks` sub-options under Group `Contents`), added SWR route caching + hover prefetching + instant URL sync, and wrapped dynamic banners, views, and Sync sub-tabs in `SmoothBanner` and `SmoothViewStage`.

### Files Created / Modified
- **Created**:
  - `src/components/SmoothTransitions.tsx`
  - `src/lib/pass71.test.ts` (6 `node:test` cases)
- **Modified**:
  - `src/lib/motion.ts`, `src/lib/route-cache.ts`
  - `src/components/ArenaFilterRail.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/app/[username]/following/page.tsx`
  - `src/components/HomeWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/OfflineVaultWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/NotificationsWorkspace.tsx`, `src/components/SettingsWorkspace.tsx`
  - Updated superseded legacy assertions in `src/lib/pass32.test.ts`, `src/lib/pass38.test.ts`, `src/lib/pass45.test.ts`, `HANDOFF.md`

### Exact Verification Outputs (Pass 71)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **436 pass, 0 fail** across 69 files in `7.87s` (all prior tests + 6 new tests in `src/lib/pass71.test.ts`).
- **ESLint (`npm run lint` / `lint_applet`)**: `0 errors, 0 warnings`.
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).

---

## Pass 72 — Unified Feed Stream, Interruptible Reversal Motion & Are.na Archival Refinement

### Summary of Changes
1. **Removed Feed Source Toggles & Unified Chronological Stream (`src/components/HomeWorkspace.tsx`)**:
   - Completely removed the `"All"`, `"Network"`, and `"My Activity"` feed source toggle bar, `FeedSourceFilter` state, and `?source=` URL branching.
   - Merged local workspace activity and live Are.na network activity unconditionally via `mergeUnifiedFeedItems(feedGroups, activeArenaFeedItems, "all")`.
   - Calmed Home breadcrumb typography (`font-medium`, symmetric `220ms` color transition), refined Feed activity headers (removed redundant `· Are.na` suffix, softened dividers to `divide-arena-border/65`, quieted actor/channel/timestamp hierarchy), and simplified Feed block captions to match the quiet single-line Are.na caption style in `BlockCard` and `DiscoveryFeedPanel`.
2. **Interruptible Critically-Damped Motion (Zero Mid-Cycle Jumps)**:
   - `src/lib/specular-fx.ts`: Exported `stepSpecularDamping(current, target, dtMs, halfLifeMs)` (frame-rate-independent critically-damped exponential lerp, zero overshoot) and upgraded `attachSpecularSheen` to interpolate `--spec-x`, `--spec-y`, and `--spec-active` in a self-terminating rAF loop. Re-entering a floating surface mid-fade glides smoothly from the exact live sheen position instead of snapping/teleporting across the surface, and auto-stops once settled.
   - `src/components/ArenaFilterRail.tsx`: Replaced CSS-transition-restarting indicator dots with zero-render `useGlidingIndicator` powered by `stepSpecularDamping` for both main desktop rail and `DesktopSubRail`, eliminating timer jumps on rapid reversals or `SmoothCollapse` resizes while tightening rail hairlines (`border-arena-border/80`, `pl-3`).
   - `src/components/SmoothTransitions.tsx`, `src/components/BlockHoverOverlay.tsx`, `src/components/ArenaChannelTile.tsx`, `src/components/BlockCard.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/TopBar.tsx`, `src/app/globals.css`: Standardized hover scrims, border darkens, caption color shifts, and inline collapses on symmetric `cubic-bezier(0.32, 0.72, 0, 1)` reversal curves so rapid mouse enter/leave/re-enter always reverses smoothly without sudden deceleration jumps.
3. **Authentic Are.na Hover Restraint & Flatter Archival Matte-Vellum Chrome**:
   - `src/components/BlockHoverOverlay.tsx`: Lightened archival gradient scrim (`from-black/32 via-black/18 to-black/60`) with subtle `hover:bg-black/25` action surfaces.
   - `src/app/globals.css`: Flattened Tier-1 floating chrome across all 4 themes (`light`, `dark`, `dawn`, `dusk`) with higher-opacity matte-vellum fills (`0.94` popover / `0.96` modal / `0.84–0.85` pill), gentler frost (`blur(10px) saturate(104%)` popover/pill, `blur(12px) saturate(105%)` modal), ~55% softer sheen peaks, flatter shadows, and removed competing CSS `transition: opacity` on `[data-spec-reactive="true"]::after`.

### Files Created / Modified
- **Created**:
  - `src/lib/pass72.test.ts` (6 `node:test` cases)
- **Modified**:
  - `src/lib/specular-fx.ts`, `src/app/globals.css`
  - `src/components/HomeWorkspace.tsx`, `src/components/ArenaFilterRail.tsx`, `src/components/SmoothTransitions.tsx`, `src/components/BlockHoverOverlay.tsx`, `src/components/ArenaChannelTile.tsx`, `src/components/BlockCard.tsx`, `src/components/DiscoveryFeedPanel.tsx`, `src/components/TopBar.tsx`
  - Updated allowlisted superseded legacy assertions in `src/lib/pass27.test.ts`, `src/lib/pass33.test.ts`, `src/lib/pass38.test.ts`, `src/lib/pass43.test.ts`, `src/lib/pass45.test.ts`, `src/lib/pass50.test.ts`, `src/lib/pass55.test.ts`, `src/lib/pass59.test.ts`, `src/lib/pass67.test.ts`, `HANDOFF.md`

### Exact Verification Outputs (Pass 72)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **442 pass, 0 fail** across 70 files in `8.08s` (all prior tests + 6 new tests in `src/lib/pass72.test.ts`).
- **ESLint (`npm run lint` / `lint_applet`)**: `0 errors, 0 warnings`.
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).


---

## Pass 73 — GitHub README, Generic Docker Setup, LLM Home-Server Mapper & Pre-Release Polish

### Summary of Changes
1. **GitHub README & Open-Source License**:
   - `README.md` (NEW): Authored flagship public GitHub README with CI/GHCR/License badges, feature highlights, 3-step GHCR Quick Start (`ghcr.io/geneyuus/loc.al:latest`), ASCII architecture overview, Web Clipper instructions, zero-downtime update commands, local dev instructions, security notes, and direct links to all deployment guides.
   - `LICENSE` (NEW): Added standard MIT License.
2. **Standalone Generic Docker Setup (Zero Breakage to Jellyserve)**:
   - `docker-compose.yml` (NEW): Added standalone, platform-neutral pull-only GHCR Compose stack (`loc-al-db`, `loc-al-redis`, `loc-al`) with configurable `LOC_AL_PORT`, `LOC_AL_BIND_HOST`, `LOC_AL_DATA_DIR`, `TZ`, memory limits, internal-only Postgres/Redis networking, and full healthchecks — keeping all Windows Jellyserve files (`DEPLOY_JELLYSERVE.md`, `docker/docker-compose.snippet.yml`, `docker/docker-compose.build.yml`, `docker/.env.example`, `docker/install-jellyserve.ps1`, `docker/update-jellyserve.ps1`, `docker/Dockerfile`, `.github/workflows/docker-publish.yml`) untouched and 100% compatible.
   - `docs/DOCKER_SETUP.md` (NEW): Dedicated generic Docker setup guide covering prerequisites (`amd64` GHCR pull vs. `arm64` local build), secret generation (Linux/macOS/PowerShell), Linux/NAS `uid 1001:1001` ownership setup, complete environment variable reference, reverse proxy recipes (Caddy, Nginx, Traefik, Tailscale Serve), updates, backup/restore, Web Clipper setup, and troubleshooting.
3. **LLM Home-Server Mapper Playbook**:
   - `docs/LLM_SERVER_MAPPER.md` (NEW): Ready-to-paste prompt and 4-stage DevOps mapping protocol for Claude, ChatGPT, Gemini, or CLI coding agents (Claude Code, Codex, Gemini CLI, Cursor), complete with read-only server snapshot snippets, verified `loc.al` runtime ground truth, conflict/port/UID/proxy audit rules, and strict non-disruption safety rules.
4. **Final Pre-Release Polish & Health DX**:
   - `.env.example`, `docs/ARENA_SELF_HOSTED_AUTH.md`, `extension/popup.html`, `extension/popup.js`: Sanitized personal Tailscale IP (`100.78.162.22`), Jellyserve path references, and unused `MY_GEMINI_API_KEY` placeholder to neutral defaults (`http://localhost:3080`, `http://100.x.y.z:3080`) while preserving `LOC_AL_IMAGE="ghcr.io/geneyuus/loc.al:latest"`.
   - `.dockerignore`: Excluded non-runtime release docs (`README.md`, `LICENSE`, `docs`, `docker-compose.yml`) from Docker build context.
   - `src/app/api/health/route.ts`: Added non-blocking Redis L2 cache status (`connected` | `degraded` | `disabled`) and `version` field while preserving 100% backwards-compatible status codes and payload fields.
   - `docker/entrypoint.sh`: Added pure-ASCII target URL & health hint startup log line while preserving early signal traps and POSIX `/bin/sh -n` compliance.
   - `src/app/not-found.tsx`, `src/app/error.tsx`, `src/app/global-error.tsx`: Aligned recovery page body copy and action buttons to `text-[13px]` and `h-9` editorial floor.

### Files Created / Modified
- **Created**:
  - `README.md`, `LICENSE`, `docker-compose.yml`, `docs/DOCKER_SETUP.md`, `docs/LLM_SERVER_MAPPER.md`, `src/lib/pass73.test.ts` (5 `node:test` cases)
- **Modified**:
  - `.env.example`, `.dockerignore`, `docs/ARENA_SELF_HOSTED_AUTH.md`, `extension/popup.html`, `extension/popup.js`, `docker/entrypoint.sh`, `src/app/api/health/route.ts`, `src/app/not-found.tsx`, `src/app/error.tsx`, `src/app/global-error.tsx`, `HANDOFF.md`

### Exact Verification Outputs (Pass 73)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **447 pass, 0 fail** across 71 files (`node --test src/lib/docker-ci.test.ts` also 100% pass).
- **ESLint (`npm run lint` / `lint_applet`)**: `0 errors, 0 warnings`.
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).


---

## Pass 76 — Mirrored Collaborator Channel Access & Contributions, Dual-Source User Search, PDF.js v6 Crash Fix & Virtualized Long-Document PDF Viewer

### Summary of Changes
1. **Mirrored External Collaborator Channels & Block Additions**:
   - `src/db/schema.ts` & `src/db/migrate.ts`: Added `channel_collaborators` join table (`channel_id`, `user_id`, `can_add_blocks`, `source`, `synced_at` + composite PK & lookup indexes) with idempotent startup DDL.
   - `src/lib/channel-collaborators.ts` (NEW, worker-safe): Added `detectArenaRemoteCollaboratorCanAdd`, `upsertChannelCollaborator`, `getChannelCollaboratorAccess`, and `getCollaboratorAccessMapForChannels`.
   - `src/lib/auth-policy.ts`, `src/lib/auth.ts`, `src/lib/media-access.ts`: Authorized explicit collaborators to view private mirrored channels, read their mirrored private media, and add/connect blocks (`canAddBlocks`) while keeping channel management strictly owner-only.
   - `src/lib/sync-engine.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`: Persisted collaborator grants during profile pulls and channel mirrors (in both PostgreSQL and Demo Mode) and enabled Are.na write-through for collaborator block additions when write scope is available.
   - `src/app/api/channels/[slug]/route.ts`, `src/app/api/channels/route.ts`, `src/app/api/media/[...key]/route.ts`, `src/app/api/connections/route.ts`, `src/app/api/blocks/route.ts`, `src/app/api/blocks/upload/route.ts`, `src/app/api/bridge/connect/route.ts`, `src/app/api/discovery/connect/route.ts`, `src/app/api/channels/[slug]/refresh/route.ts`, `src/app/api/export/[slug]/route.ts`, `src/app/api/blocks/[id]/route.ts`: Wired collaborator access, added on-demand live Are.na self-heal for already-mirrored private collaborator channels, and exposed `isCollaborator` / `canAddBlocks`.
   - `src/components/ChannelWorkspace.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ConnectPopover.tsx`, `src/components/DiscoveryConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/BlockLightbox.tsx`, `src/lib/create-flow.ts`: Enabled collaborator block additions, drag-and-drop uploads, and channel picker selection while keeping owner-only channel editing/reordering locked.
2. **Dual-Source User Search (Local + Live Are.na)**:
   - `src/lib/types.ts`, `src/lib/search-query.ts`, `src/lib/demo-store.ts`, `src/app/api/search/route.ts`: Added `"User"` search type, `SearchUserResult`, local PG/Demo user matching, concurrent live Are.na `search.querySafe({ type: ["User"] })` with direct `users.get(slug)` fallback on HTTP 403, and deduplicated local+remote merging.
   - `src/components/TopBar.tsx` & `src/components/SearchWorkspace.tsx`: Added Users results to the instant search dropdown, added `"User"` to the `/search` Type filter rail, and rendered a matte Users grid linking directly to `/[username]`.
3. **PDF.js v6 Runtime Crash Fix & Virtualized Long-Document PDF Viewer**:
   - `src/lib/pdf-viewer-utils.ts` (NEW): Added `safeDestroyPdfDocument` (preventing `t.destroy is not a function` on `pdfjs-dist@6.5.438`), `computeSafePdfCanvasDimensions` (clamping canvas edge <= 8192px and area <= 12,000,000px^2), `buildPdfDocumentOptions` (256 KiB Range streaming for `/api/media/`), and `computeVisiblePageWindow` (bounding active canvases to <= 10).
   - `src/app/api/media/[...key]/route.ts`: Exported HTTP `HEAD` handler sharing auth, ETag, `Accept-Ranges: bytes`, and `Content-Length` with `GET` for PDF.js byte-range streaming.
   - `src/components/viewers/InlinePdfViewer.tsx` & `src/components/PresentationMode.tsx`: Upgraded to virtualized continuous multi-page scroll (`mx-auto w-fit` zero zoom clipping, shared `IntersectionObserver` scroll-synced toolbar, per-page canvas buffer cleanup) and replaced the raw PDF iframe in `PresentationMode` with `<InlinePdfViewer>`.
   - `scripts/run-next-build.mjs`: Enforced `NODE_ENV: 'production'` during preview builds so non-standard container `NODE_ENV` values never break Next.js static error-page prerendering.

### Files Created / Modified
- **Created**:
  - `src/lib/channel-collaborators.ts`, `src/lib/pdf-viewer-utils.ts`, `src/lib/pass76.test.ts` (6 `node:test` cases)
- **Modified**:
  - `src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/types.ts`, `src/lib/auth-policy.ts`, `src/lib/auth.ts`, `src/lib/media-access.ts`, `src/lib/search-query.ts`, `src/lib/sync-engine.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`, `src/lib/create-flow.ts`
  - `src/app/api/channels/[slug]/route.ts`, `src/app/api/channels/route.ts`, `src/app/api/channels/[slug]/refresh/route.ts`, `src/app/api/media/[...key]/route.ts`, `src/app/api/connections/route.ts`, `src/app/api/blocks/route.ts`, `src/app/api/blocks/upload/route.ts`, `src/app/api/blocks/[id]/route.ts`, `src/app/api/bridge/connect/route.ts`, `src/app/api/discovery/connect/route.ts`, `src/app/api/export/[slug]/route.ts`, `src/app/api/search/route.ts`
  - `src/components/ChannelWorkspace.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ConnectPopover.tsx`, `src/components/DiscoveryConnectPopover.tsx`, `src/components/BridgeConnectPopover.tsx`, `src/components/BlockLightbox.tsx`, `src/components/TopBar.tsx`, `src/components/SearchWorkspace.tsx`, `src/components/viewers/InlinePdfViewer.tsx`, `src/components/PresentationMode.tsx`
  - `scripts/run-next-build.mjs`, `src/lib/pass72.test.ts`, `HANDOFF.md`

### Exact Verification Outputs (Pass 76)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **465 pass, 0 fail** across 74 files in `8.94s`.
- **ESLint (`npm run lint`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`npm run build`)**: Exit code `0`, `Compiled successfully in 59s`, `Generating static pages (26/26)` (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 77 — Docker Container Upgrade Vault Backfill, Stale Cache Invalidation & Collaborator Refresh Self-Heal

### Summary of Changes
1. **Zero-Network Local LQIP Backfill & Full-Vault Repair Pagination**:
   - `src/lib/storage.ts`: Exported worker-safe `generateBlurDataUrlFromMediaPath(relativePath)` with strict `resolveMediaPath()` confinement and raster-only filtering to generate 24px WebP q20 `blurDataUrl` previews directly from existing `/data/media` files without re-downloading from Are.na.
   - `src/lib/block-repair.ts`: Upgraded `repairDatabaseBlocks()` to cursor-paginate by `blocks.id` in batches of 400 (up to 4,000 rows per sweep) so vaults with more than 400 blocks no longer leave older mirrored blocks unrepaired.
   - `src/lib/media-heal.ts` & `src/lib/sync-engine.ts`: Backfilled missing `blurDataUrl` locally from existing healthy files on disk during media healing and channel sync fast-paths.
   - `src/lib/vault-upgrade-backfill.ts` (NEW, worker-safe) & `src/lib/build-revision.ts` (NEW, zero-dependency): Added `getBuildRevision()`, `purgeStaleHttpCachesOnUpgrade()` (scoped exclusively to `arena:v3:*` Redis keys + non-sentinel `arena_http_cache` rows while leaving BullMQ queues untouched), `backfillLocalMediaBlurDataUrls()`, and `runVaultUpgradeBackfill()`.
2. **Automatic Worker Boot Upgrade Pipeline & Revision-Aware Cache Busting**:
   - `src/lib/types.ts`, `src/lib/queue.ts`, `src/worker/index.ts`: Added `"backfill-vault-upgrade"` BullMQ job; on container startup, the worker detects new `LOC_AL_BUILD_REVISION` deployments, purges stale Redis/PostgreSQL Are.na HTTP caches, enqueues a deduplicated `backfill-vault-upgrade` sweep, and opportunistically triggers autopilot sync for connected users to populate collaborator grants and fresh metadata.
   - `.github/workflows/docker-publish.yml` & `docker/Dockerfile`: Injected `LOC_AL_BUILD_REVISION=${{ github.sha }}` (100% pure ASCII).
   - `src/app/api/health/route.ts` & `src/app/layout.tsx`: Exposed `buildRevision` in `/api/health` and emitted `<meta name="loc-al-build">` in `<head>`.
   - `src/lib/route-cache.ts`: Added `ROUTE_CACHE_BUILD_VERSION_KEY` (`loc_al_rc_build`) and `syncRouteCacheBuildRevision()` so browsers automatically discard pre-upgrade `sessionStorage["loc_al_rc_v1"]` payloads on container updates while preserving the existing array format.
3. **Collaborator Refresh Self-Heal, On-Demand Maintenance Route & Demo Mode Parity**:
   - `src/app/api/channels/[slug]/refresh/route.ts`: Added `arenaSlug` lookup fallback and fail-closed on-demand Are.na collaborator self-heal before `canViewChannel(...)` so upgrading an existing DB no longer causes false `404`s when refreshing mirrored private collaborator channels.
   - `src/lib/demo-store.ts` & `src/app/api/sync/backfill/route.ts` (NEW): Added `backfillDemoVaultMedia()` for Demo Mode parity and an authenticated, same-origin `POST /api/sync/backfill` maintenance endpoint.
   - `src/components/settings/ArenaConnectionSection.tsx`: Added a quiet matte `"Backfill media & caches"` action inside **Settings -> Account & Are.na -> Sync options** that invokes `POST /api/sync/backfill`, invalidates client route caches, and reports exact backfilled/repaired counts.

### Files Created / Modified
- **Created**:
  - `src/lib/build-revision.ts`, `src/lib/vault-upgrade-backfill.ts`, `src/app/api/sync/backfill/route.ts`, `src/lib/pass77.test.ts` (5 `node:test` cases)
- **Modified**:
  - `src/lib/storage.ts`, `src/lib/block-repair.ts`, `src/lib/media-heal.ts`, `src/lib/sync-engine.ts`, `src/lib/types.ts`, `src/lib/queue.ts`, `src/worker/index.ts`, `src/lib/route-cache.ts`, `src/lib/demo-store.ts`
  - `src/app/layout.tsx`, `src/app/api/health/route.ts`, `src/app/api/channels/[slug]/refresh/route.ts`, `src/components/settings/ArenaConnectionSection.tsx`
  - `docker/Dockerfile`, `.github/workflows/docker-publish.yml`, `HANDOFF.md`

### Exact Verification Outputs (Pass 77)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **470 pass, 0 fail** across 75 files in `7.88s`.
- **Docker & CI Bundle Audit (`node --test src/lib/docker-ci.test.ts`)**: **5 pass, 0 fail** (including Node 22 `worker.mjs` & `migrate.cjs` smoke test and pure-ASCII check).
- **ESLint (`npm run lint` / `lint_applet`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 78 — Profile Collaborative Channels, Multi-Source Collaborator Discovery & Badged Mirror-and-Refresh Button

### Summary of Changes
1. **Multi-Source Are.na Collaborator Discovery & Group-Owner Collision Safety**:
   - `src/lib/channel-collaborators.ts`: Added worker-safe `extractRemoteChannelOwner`, `isRemoteChannelOwnedByUser` (Group-namespace safe), and `discoverArenaUserProfileChannels` combining `/v3/users/:slug/contents?type=Channel`, `/v3/search?query=*&type=Channel&scope=my` (non-fatal on free-tier HTTP 403), and `/v3/users/:slug/groups` -> `/v3/groups/:slug/contents?type=Channel`.
   - `src/lib/sync-engine.ts`: Hardened `upsertRemoteAuthor` / `buildAuthorCacheKey` / `upsertRemoteAuthorCached` so Are.na Group numeric IDs never collide with personal `localOwnerUserId` or `users.arena_user_id`; upgraded `pullFromArena` to use `discoverArenaUserProfileChannels` and preserve collaborator grants even on `bridgeSyncMode === "none"` channels; exported worker-safe `reconcileOwnerCollaborativeChannelsFromArena`.
   - `src/lib/demo-arena-sync.ts`: Upgraded `runDemoArenaSync` to use `discoverArenaUserProfileChannels`.
2. **Profile Channels Tab Collaborative Inclusion & True Owner Attribution**:
   - `src/app/api/users/[username]/route.ts`: Expanded local profile channel query to include channels where the profile user appears in `channel_collaborators` (while strictly enforcing `visibleChannelSql(viewerId)` fail-closed), joined `users` on `channels.ownerId` so collaborative channels carry their true `ownerUsername`/`ownerFullName`, hydrated `isCollaborator`/`canAddBlocks`, flagged remote/merged collaborative channels when owner differs from the profile user, and scheduled `reconcileOwnerCollaborativeChannelsFromArena` inside the non-blocking `after()` owner refresh.
   - `src/app/api/auth/arena/refresh-profile/route.ts`: Runs `reconcileOwnerCollaborativeChannelsFromArena` alongside `syncArenaSocialGraph` on manual profile refresh.
   - `src/lib/demo-store.ts`: Updated `getDemoProfile` to include collaborative channels from `store.collaborators` with true owner metadata and `isCollaborator: true`.
   - `src/components/ProfileWorkspace.tsx`: Displayed a subtle inline `· Collaborator` label (`data-collaborator-label="true"`) alongside `by @owner` on collaborative channel cards inside the Profile **Channels** tab.
3. **Unified Badged `MirrorChannelButton` with Click-to-Refresh Across All Workspaces**:
   - `src/components/MirrorChannelButton.tsx` (NEW): Shared matte button (`size`: `"default" | "compact" | "inline"`) displaying a crisp inline checkmark `Mirrored` badge (`data-mirrored-badge="true"`) when a channel is already mirrored and invoking `refreshMirroredChannelFromArena` (`POST /api/channels/[slug]/refresh` with fallback to `POST /api/bridge/sync` + route cache invalidation) on click.
   - `src/components/ChannelHeader.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`: Replaced hidden-when-mirrored logic with `MirrorChannelButton` so already-mirrored channels keep the Mirror button visible with its `Mirrored` badge and refresh cleanly on click.

### Files Created / Modified
- **Created**:
  - `src/components/MirrorChannelButton.tsx`, `src/lib/pass78.test.ts` (4 `node:test` cases)
- **Modified**:
  - `src/lib/channel-collaborators.ts`, `src/lib/sync-engine.ts`, `src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`
  - `src/app/api/users/[username]/route.ts`, `src/app/api/auth/arena/refresh-profile/route.ts`
  - `src/components/ChannelHeader.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`
  - `src/lib/pass75.test.ts`, `HANDOFF.md`

### Exact Verification Outputs (Pass 78)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **474 pass, 0 fail** across 76 files.
- **ESLint (`npm run lint` / `lint_applet`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 78 (Follow-Up) — Unified Mirrored Status Indicators & Sync-Mode Visibility

### Summary of Changes
1. **Sync-Mode Propagation in Local Import Lookups (PostgreSQL & Demo Mode)**:
   - `src/lib/types.ts`: Added optional `bridgeSyncMode?: BridgeSyncMode` to `LocalChannelImportStatus`.
   - `src/lib/local-import-lookup.ts`: Selected `bridgeSyncMode: channels.bridgeSyncMode` under `visibleChannelSql(params.viewerUserId)` and added `rankBridgeSyncMode` / `shouldPreferChannelImportCandidate` so duplicate mirrors deterministically prefer active sync modes (`bidirectional` > `pull_mirror` > `none`) before breaking ties by highest `importedBlockCount`.
   - `src/lib/demo-store.ts`: Updated `lookupDemoLocalImports` to populate `bridgeSyncMode` with identical active sync-mode priority for Demo Mode parity.
2. **Quiet Pure-Monochrome `MirroredStatusBadge` Embedded in `MirrorChannelButton` & Metadata Slots**:
   - `src/lib/mirrored-status.ts` (NEW): Zero-dependency `formatMirroredStatusLabel` (`"Mirrored · Bidirectional"`, `"Mirrored · Pull"`, `"Mirrored"`) and `getMirroredStatusTitle` helpers.
   - `src/components/MirroredStatusBadge.tsx` (NEW): Calm pure-monochrome Are.na-native status indicator (`text-arena-fg-muted`, `Check` icon, `rounded-[var(--arena-radius-1)]`, optional `<Link>` and count label).
   - `src/components/MirrorChannelButton.tsx`: Added `syncMode` / `compactBadge` props, replaced the non-monochrome `arena-open-*` inline badge with the embedded monochrome `<MirroredStatusBadge>`, and added `invalidateRouteCache("/api/search")` to `refreshMirroredChannelFromArena`.
3. **Consistent Sync-Mode Visibility & Search Cache Invalidation Across All 6 Surfaces**:
   - `src/components/GroupDetailWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`: Passed `syncMode` (from `localImport.bridgeSyncMode` or optimistic state) into `MirrorChannelButton` and added `/api/search` (and `/api/arena/groups`) cache invalidation on mirror.
   - `src/components/ProfileWorkspace.tsx`: Rendered compact `<MirroredStatusBadge>` below the updated timestamp in Col 1 for mirrored channels, passed `syncMode` into `MirrorChannelButton`, and added `/api/search` cache invalidation.
   - `src/components/ArenaHubWorkspace.tsx`: Replaced bare `Imported` links in header and channel list cards with `<MirroredStatusBadge>`, persisted optimistic `BridgeSyncMode` in `mirroredChannelIds`, passed `syncMode` to `MirrorChannelButton`, and added `/api/search` cache invalidation.
   - `src/components/ChannelHeader.tsx`: Rendered `<MirroredStatusBadge>` in the metadata line for own mirrored channels, passed `syncMode` to both `MirrorChannelButton` placements, and added `/api/search` cache invalidation.
   - `src/components/SearchWorkspace.tsx`: Rendered `<MirroredStatusBadge>` beneath mirrored channel tiles in Search results.

### Files Created / Modified
- **Created**:
  - `src/lib/mirrored-status.ts`, `src/components/MirroredStatusBadge.tsx`
- **Modified**:
  - `src/lib/types.ts`, `src/lib/local-import-lookup.ts`, `src/lib/demo-store.ts`
  - `src/components/MirrorChannelButton.tsx`, `src/components/GroupDetailWorkspace.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/ArenaHubWorkspace.tsx`, `src/components/ChannelHeader.tsx`, `src/components/SearchWorkspace.tsx`
  - `src/lib/pass78.test.ts` (appended 4 new `node:test` cases; 8 total in file), `HANDOFF.md`

### Exact Verification Outputs (Pass 78 Follow-Up)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **478 pass, 0 fail** across 76 files in `7.57s`.
- **ESLint (`npm run lint` / `lint_applet`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 79 — Collaborative Channels on Profile, Owner Attribution & Header Clarity

### Summary of Changes
1. **Profile Collaborative Membership, Real Owner Attribution & Collected Blocks Scope**:
   - `src/app/api/users/[username]/route.ts`: Verified combined owned + `channel_collaborators` membership (`userChannelMembershipSql`) gated by `visibleChannelSql(viewerId)` and `innerJoin(users, eq(channels.ownerId, users.id))` for real `ownerUsername` / `ownerFullName`; expanded `collectedConditions` to include blocks in both owned and collaborative channels under fail-closed visibility; added `sort=blocks` alias alongside `connections`, `updated`, `newest`, `oldest`, `alpha`; preserved `bridgeSyncMode` and `canAddBlocks` on remote user fallback.
2. **Remote Channel Collaborator Capability Propagation**:
   - `src/lib/types.ts`, `src/lib/arena-bridge-core.ts`: Extended `BridgeRemoteChannelPreview` with `can` and `canAddBlocks` and extracted Are.na `can.add_to` / `abilities.add_to` capabilities via `detectArenaRemoteCollaboratorCanAdd` inside `normalizeRemoteChannel`.
   - `src/app/api/channels/[slug]/route.ts`: Populated `isCollaborator` and `canAddBlocks` on unmirrored remote fallback responses (`resolveRemoteArenaChannelFallback`) using `detectArenaRemoteCollaboratorCanAdd` when an authenticated viewer is present.
3. **Profile Channels Ownership Filter & Channel Header / Workspace Clarity**:
   - `src/components/ProfileWorkspace.tsx`: Preserved real `by {channel.ownerUsername} · Collaborator` attribution and canonical `/{ownerUsername}/{slug}` links; added a quiet monochrome underlined `All / Owned / Collaborative` filter inside the **Channels** tab rendered strictly when `collaborativeChannelCount > 0`.
   - `src/components/ChannelHeader.tsx`: Surfaced collaborator status accurately across both live remote and locally mirrored channels (`Collaborator · Live from @owner on Are.na`, `Live from @owner on Are.na`, `Collaborator · @owner on Are.na`, `Collaborator (Read-only) · @owner on Are.na`, `Mirrored from @owner on Are.na · Read-only`).
   - `src/components/ChannelWorkspace.tsx`: Verified `canContribute` (`isOwnChannel || canAddBlocks`) enables inline `AddBlockCard`, canvas file drag-and-drop uploads, and TopBar `+ Add block` default channel targeting on mirrored collaborative channels while keeping channel Edit/Delete/Reorder/Pin/Disconnect strictly gated to `isOwnChannel`.
4. **Demo-Mode Parity & Regression Coverage**:
   - `src/lib/demo-store.ts`: Updated `getDemoProfile` so `collectedBlocks` includes external blocks from both owned and collaborative channels and matched SQL deterministic tie-breakers on `newest` sort.
   - `src/lib/pass79.test.ts` (NEW): Added 5 `node:test` regression cases covering Profile SQL membership/privacy, real owner join & remote collaborator flags, ProfileWorkspace attribution & conditional filter, ChannelHeader & ChannelWorkspace gating, and Demo Mode `getDemoProfile` parity.

### Files Created / Modified
- **Created**:
  - `src/lib/pass79.test.ts` (5 `node:test` cases)
- **Modified**:
  - `src/lib/types.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/demo-store.ts`
  - `src/app/api/users/[username]/route.ts`, `src/app/api/channels/[slug]/route.ts`
  - `src/components/ProfileWorkspace.tsx`, `src/components/ChannelHeader.tsx`, `src/components/ChannelWorkspace.tsx`
  - `HANDOFF.md`

### Exact Verification Outputs (Pass 79)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **483 pass, 0 fail** across 77 files in `7.49s`.
- **ESLint (`npm run lint` / `lint_applet`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).
- **Unresolved Items**: None.

---

## Pass 80 — First-Class Are.na Group Mirroring (Schema, Sync Engine, Autopilot & UI)

### Summary of Changes
1. **Schema, Idempotent Startup Migration, Media Authorization & Reclamation**:
   - `src/db/schema.ts`, `src/db/migrate.ts`: Added `mirrored_groups` (with `mirrored_groups_user_arena_group_unique_idx`, `mirrored_groups_user_slug_idx`, and `mirrored_groups_avatar_path_idx`) and `mirrored_group_channels` (composite PK + `mirrored_group_channels_channel_id_idx`) with Drizzle relations and idempotent `CREATE TABLE IF NOT EXISTS` / `CREATE [UNIQUE] INDEX IF NOT EXISTS` startup DDL.
   - `src/app/api/media/[...key]/route.ts`, `src/lib/media-reclaim.ts`: Authorized mirrored group avatars via `mirroredGroups.avatarPath` under fail-closed `404` media checks and protected active group avatars from disk reclamation.
2. **Worker-Safe Group Sync Engine, BullMQ Queue & Autopilot Refresh**:
   - `src/lib/sync-dedupe.ts`, `src/lib/queue.ts`, `src/worker/index.ts`: Added `normalizeGroupSyncLockKey`, `buildGroupSyncJobId`, `SyncGroupJobData`, `enqueueSyncGroup`, `cancelQueuedSyncGroupJobs`, and worker `case "sync-group":`.
   - `src/lib/sync-engine.ts`: Added worker-safe `normalizeArenaGroupInput`, `mirrorRemoteGroup` (paginates group channels up to 10 pages / 500 channels, mirrors avatar locally via SSRF-safe `mirrorArenaAvatarToLocal`, upserts `mirrored_groups`, delegates each channel with bounded concurrency `2` to `syncArenaChannel`, upserts `mirrored_group_channels`, and prunes stale links when pagination completes), and `refreshMirroredGroupsForUser` hooked into `runUserPullSync` so active `pull_mirror` groups auto-refresh during Autopilot ticks.
3. **Group Mirror APIs, Group-Only Channel Cleanup, Offline Fallback & Demo-Mode Parity**:
   - `src/app/api/bridge/mirror-group/route.ts` (NEW): `POST` endpoint enforcing CSRF (`isAllowedCookieOrigin`) + `requireWriteActor`, defaulting `syncMode` to `"pull_mirror"`, enqueuing `sync-group` via BullMQ with seamless inline fallback when Redis is unavailable, and full Demo Mode parity.
   - `src/app/api/sync/groups/[id]/route.ts` (NEW): `PATCH` (pause/resume Autopilot sync mode) and `DELETE` (removes `mirrored_groups` row AND cleans up group-only synthetic external mirrored channels, orphan `arena_bridged` blocks, and unreferenced media while preserving user-owned channels, shared group channels, and collected blocks — zero remote Are.na deletions) guarded by `isAllowedCookieOrigin` + local owner/admin authorization.
   - `src/lib/local-import-lookup.ts`, `src/app/api/arena/groups/route.ts`, `src/app/api/arena/groups/[slug]/route.ts`, `src/app/api/arena/following/route.ts`, `src/app/api/sync/status/route.ts`: Annotated `group.localImport` across Groups, Group Detail, and Following; exposed `mirroredGroups` in `/api/sync/status`; and added local PostgreSQL / Demo Mode offline fallback (`servedFromLocalCache: true`) when Are.na is unreachable or `?source=local`.
   - `src/lib/demo-store.ts`: Added `DemoMirroredGroupRecord` and `upsertDemoMirroredGroup`, `listDemoMirroredGroups`, `getDemoMirroredGroupBySlug`, `updateDemoMirroredGroupMode`, and `deleteDemoMirroredGroup`.
4. **Group Mirror UI Controls, Offline Fallback Banners & Settings Table**:
   - `src/components/GroupDetailWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`: Added `"Mirror Group"` / `"Mirror"` and `"Refresh"` controls defaulting to `pull_mirror`, `<MirroredStatusBadge>` with `mirrored/total` channel counts, cross-surface cache invalidation + `emitVaultMutation`, and subtle monochrome local-mirror fallback banners (`servedFromLocalCache`) with `"Retry live"`.
   - `src/components/settings/AutopilotChannelsSection.tsx`: Added **Mirrored Groups** hairline table below **Followed Channels** with `Pause`/`Resume`, `Refresh`, and inline two-step `Remove`/`Cancel` confirmation.
   - `src/lib/pass80.test.ts` (NEW): Added 7 `node:test` suites covering schema/migration/media auth, worker import purity, `syncArenaChannel` delegation & Autopilot hooks, input/lock normalization, API security & offline fallback, UI controls, and Demo Mode group-only channel cleanup.

### Files Created / Modified
- **Created**:
  - `src/app/api/bridge/mirror-group/route.ts`
  - `src/app/api/sync/groups/[id]/route.ts`
  - `src/lib/pass80.test.ts` (7 `node:test` cases)
- **Modified**:
  - `src/db/schema.ts`, `src/db/migrate.ts`, `src/lib/types.ts`, `src/lib/vault-events.ts`, `src/lib/sync-dedupe.ts`, `src/lib/queue.ts`, `src/lib/sync-engine.ts`, `src/worker/index.ts`, `src/lib/media-reclaim.ts`, `src/lib/local-import-lookup.ts`, `src/lib/demo-store.ts`
  - `src/app/api/media/[...key]/route.ts`, `src/app/api/arena/groups/route.ts`, `src/app/api/arena/groups/[slug]/route.ts`, `src/app/api/arena/following/route.ts`, `src/app/api/sync/status/route.ts`
  - `src/components/GroupDetailWorkspace.tsx`, `src/components/GroupsWorkspace.tsx`, `src/components/FollowingWorkspace.tsx`, `src/components/settings/AutopilotChannelsSection.tsx`
  - `HANDOFF.md`

### Exact Verification Outputs (Pass 80)
- **TypeScript (`./node_modules/.bin/tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`bun test --conditions=react-server src/lib/*.test.ts`)**: **490 pass, 0 fail** across 78 files in `12.72s` (all prior tests + 7 new tests in `src/lib/pass80.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`).
- **Unresolved Items**: None.



---

## Pass 81 — Container RAM Stability (4 GB / 0-Swap) + Page-Refresh Auto-Sync & Collaborative Hydration (Completed)

### Root Causes & Fixes
1. **Container Build & Check OOM Elimination (`4096 MB` / `0 Swap`)**:
   - `scripts/task-lock.mjs`: Added compact V8 semi-space capping (`--max-semi-space-size=16`) to `applyHeapCap` (disabled on `LOCAL_DOCKER_BUILD=true`) alongside `--max-old-space-size` override and `--enable-source-maps` stripping.
   - `scripts/run-next-dev.mjs`: Lowered non-Docker dev server heap cap from `1536 MB` to `896 MB` (`semiSpaceMb: 16`), reclaiming >1 GB of baseline RAM headroom (`~2.65 GB` available after restart).
   - `next.config.ts`: Always disabled Webpack persistent cache (`config.cache = false`, `config.parallelism = 1`) in non-Docker preview containers, tightened `onDemandEntries` (`maxInactiveAge: 10_000`, `pagesBufferLength: 1`), and disabled throwaway preview `.next-build` JS minification/source maps while keeping `LOCAL_DOCKER_BUILD=true` production standalone builds 100% untouched.
   - `scripts/run-typecheck.mjs`, `scripts/run-tests.mjs`, `scripts/run-eslint.mjs`, `scripts/run-next-build.mjs`, `package.json`: Added lock-serialized `npm run typecheck` and `npm run test` scripts behind `scripts/task-lock.mjs` and calibrated heap caps (`1024 MB` for `tsc`/`eslint`/`test`, `1152 MB` for preview `next build`) so concurrent invocations never overlap in RAM.
2. **Page-Refresh Auto-Sync & Collaborative Channel Hydration**:
   - `src/lib/page-refresh-sync.ts` (NEW): Added browser reload detection, one-shot initial-document path gating (keeps SPA `<Link>` navigation 0ms), persistent per-scope cooldowns (`30s` global/profile/group, `20s` per-channel), single-flight deduplication, bounded Production run polling, and silent offline resilience.
   - `src/lib/route-cache.ts`: Marked `sessionStorage`-hydrated hot route entries stale on explicit browser reloads (`navigation.type === "reload"`) so pages still render at 0ms while immediately revalidating fresh server data.
   - `src/lib/channel-collaborators.ts`, `src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`, `src/lib/demo-arena-sync.ts`, `src/app/api/auth/arena/refresh-profile/route.ts`, `src/app/api/users/[username]/route.ts`: Added `detectExplicitArenaCollaboratorFromRemoteChannel` (self-heals `private` and `closed` collaborators without false positives on public `open` channels), returned `newlyRegisteredChannels` from `reconcileOwnerCollaborativeChannelsFromArena` to enqueue immediate block pulls, reduced background collaborator stale window to `60s`, and added full Demo Mode collaborative reconciliation parity (`reconcileDemoOwnerCollaborativeChannels`).
   - `src/components/AppChrome.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/ChannelWorkspace.tsx`, `src/components/GroupDetailWorkspace.tsx`: Wired global, owner-profile, single-board channel, and mirrored-group page-refresh auto-sync with seamless in-place updates via `emitVaultMutation`.
   - `src/lib/pass81.test.ts` (NEW) & `src/lib/tooling-reliability.test.ts`: Added 6 new Pass 81 regression tests and updated container memory-cap assertions.

### Exact Verification Outputs (Pass 81)
- **TypeScript (`npm run typecheck` / `tsc --noEmit`)**: Exit code `0` (zero errors).
- **Unit & Integration Tests (`npm run test` / `bun test --conditions=react-server src/lib/*.test.ts`)**: **496 pass, 0 fail** across 79 files in `7.58s` (all prior tests + 6 new tests in `src/lib/pass81.test.ts`).
- **ESLint (`lint_applet` / `npm run lint`)**: Exit code `0` (`0 errors, 0 warnings`).
- **Production Build (`compile_applet` / `npm run build`)**: Clean compile (`0 errors`, serialized safely behind `lint` with zero OOM).
- **Unresolved Items**: None.
