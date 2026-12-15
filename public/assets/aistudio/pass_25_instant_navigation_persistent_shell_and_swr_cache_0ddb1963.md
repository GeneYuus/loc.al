# Pass 25 — Instant Navigation: Persistent TopBar Shell, SWR Route Cache, Lazy Grid Decoding & DB Indexes

## Priority & Scope
**P0 performance pass.** Eliminates page-navigation lag across `loc.al` by lifting `<TopBar />` into the persistent root layout, introducing a stale-while-revalidate client route cache (`src/lib/route-cache.ts`) with pointer-intent prefetching, code-splitting heavy modals/tabs, adding lazy async image decoding + `content-visibility: auto` on block grids, and adding missing PostgreSQL sort/lookup indexes.

---

## Verified Bottlenecks (Post-Pass 24, Commit `4ed4e45`)

1. **13 workspaces each mount their own `<TopBar />` (`1,509` lines):** Every route transition unmounts and remounts the header, drops search/menu state, and re-fires `GET /api/arena/notifications?limit=6` (`cache: "no-store"`), which triggers up to 4 live Are.na API calls (`client.me`).
2. **Zero client SWR cache on page routes:** Unlike `BlockLightbox` (0ms via `src/lib/block-cache.ts`), navigating `/` -> `/[username]/[slug]` -> `/` discards all fetched data and flashes loading skeletons while refetching `no-store` endpoints from scratch.
3. **Synchronous image decoding on block grids:** `BlockCard.tsx` and `OfflineVaultWorkspace.tsx` render `<img>` with zero `loading="lazy"`, zero `decoding="async"`, zero `content-visibility: auto`, and zero `React.memo`.
4. **Eager monolithic bundles:** `ArenaHubWorkspace.tsx` (3,500+ lines), `AddBlockModal.tsx`, `NewChannelModal.tsx`, `ArenaConnectModal.tsx`, `ProfileSettingsModal.tsx`, and `PresentationMode.tsx` load eagerly on initial route hydration.
5. **Missing DB indexes:** `src/db/schema.ts` lacks `channels(owner_id, updated_at)`, `blocks(updated_at)`, `blocks(local_file_path)`, and `blocks(thumb_file_path)`.

---

## Required Changes

### 1. Lift `<TopBar />` into Persistent Root Layout (`src/app/layout.tsx`, `src/components/TopBar.tsx`)
- Create a lightweight client wrapper `src/components/AppChrome.tsx` mounted once inside `src/app/layout.tsx` (inside `AuthProvider` + `VaultOverlayProvider` + `LightboxNavProvider`, above `{children}`).
- Remove duplicate `<TopBar />` mounts from all 13 workspace components (`HomeWorkspace`, `ChannelWorkspace`, `ProfileWorkspace`, `OfflineVaultWorkspace`, `ArenaHubWorkspace`, `DiscoveryFeedPanel`, `SearchWorkspace`, `GroupsWorkspace`, `GroupDetailWorkspace`, `FollowingWorkspace`, `NotificationsWorkspace`, `SettingsWorkspace`, `SetupWorkspace`, `LoginWorkspace`). Keep a shared context/event hook if a page needs to pass channel-specific create context (e.g., `defaultChannelId` for `AddBlockModal`) to the persistent `<TopBar />`.
- Cache the unread notification count in `TopBar` with a **60-second client TTL** (in-memory module cache keyed by user ID) so route changes never fire `/api/arena/notifications` on every click.
- Defer `VaultOverlayProvider`'s 3 summary fetches (`/api/sync/status`, `/api/channels`, `/api/blocks?limit=1`) strictly until the splash overlay opens, and cache the summary for `30s`.

### 2. Client Stale-While-Revalidate Route Cache (`src/lib/route-cache.ts`)
- Build `src/lib/route-cache.ts` (following `src/lib/block-cache.ts`):
  - Bounded in-memory LRU cache (`maxEntries = 64`, default `staleMs = 30_000`, `maxAgeMs = 300_000`).
  - Exports: `getCachedRoute<T>(key)`, `setCachedRoute<T>(key, data)`, `fetchRouteSWR<T>(key, fetcher, { onUpdate, force })`, `prefetchRoute<T>(key, fetcher)`, and `invalidateRouteCache(prefix?)`.
  - Coalesces concurrent in-flight requests for the same key (single-flight deduplication).
- Wire `route-cache.ts` into:
  - `HomeWorkspace.tsx` (`/api/feed`, `/api/arena/feed`, `/api/channels?includePreviews=true`)
  - `ChannelWorkspace.tsx` (`/api/channels/[slug]`)
  - `ProfileWorkspace.tsx` (`/api/users/[username]`)
  - `OfflineVaultWorkspace.tsx` (`/api/channels?includePreviews=true`, `/api/blocks?limit=100`, `/api/sync/status`)
  - `ArenaHubWorkspace.tsx` (`/api/sync/status`, `/api/sync/quota`)
- Invalidate relevant cache prefixes immediately after mutations (create/edit/delete block or channel, connect/disconnect, sync complete, remove local mirror).
- Add debounced (`80ms`) `onPointerEnter` / `onFocus` prefetching on channel cards and profile links (`prefetchRoute`) so clicking renders frame 1 from memory in `< 16ms`.

### 3. Grid Image Decoding, `content-visibility` & Dynamic Modal Splitting
- In `BlockCard.tsx`, `OfflineVaultWorkspace.tsx`, `HomeWorkspace.tsx`, and `DiscoveryFeedPanel.tsx`:
  - Add `loading="lazy" decoding="async"` on all grid `<img>` tags (allow `priority?: boolean` on the first 4 above-the-fold cards to use `loading="eager" fetchPriority="high"`).
  - Wrap `BlockCard` in `React.memo`.
- In `src/app/globals.css`, add `content-visibility: auto; contain-intrinsic-size: 315px 350px;` to `.arena-block-cell` (and `contain: layout style;` on grid wrappers) so off-screen tiles skip layout/paint until near the viewport.
- Dynamically import heavy overlays (`AddBlockModal`, `NewChannelModal`, `ArenaConnectModal`, `ProfileSettingsModal`, `PresentationMode`) via `next/dynamic({ ssr: false })` so they only load when opened.

### 4. PostgreSQL Sort & Private Media Lookup Indexes (`src/db/schema.ts`, `src/db/migrate.ts`)
Add idempotent indexes (`CREATE INDEX IF NOT EXISTS`):
- `channels_owner_updated_idx` on `channels (owner_id, updated_at)`
- `blocks_updated_at_idx` on `blocks (updated_at)`
- `blocks_local_file_path_idx` on `blocks (local_file_path)`
- `blocks_thumb_file_path_idx` on `blocks (thumb_file_path)`

---

## Verification Checklist
1. Add `src/lib/pass25.test.ts` (`node:test`) asserting:
   - `route-cache.ts` serves stale hits immediately, coalesces concurrent fetches, respects LRU cap, and invalidates by prefix.
   - `<TopBar` is mounted in `AppChrome.tsx` / `layout.tsx` and NOT duplicated across the 13 workspace components.
   - `BlockCard.tsx` and `OfflineVaultWorkspace.tsx` use `loading="lazy"` and `decoding="async"`, and `globals.css` includes `content-visibility: auto` on `.arena-block-cell`.
   - `src/db/schema.ts` and `src/db/migrate.ts` define all 4 new indexes.
2. Run `./node_modules/.bin/tsc --noEmit`, `bun test --conditions=react-server src/lib/*.test.ts`, `npm run lint`, and `npm run build` — all green.
3. Update `HANDOFF.md` with Pass 25 summary and exact verification outputs.
