# Pass 19 — Unified Are.na Bridge & Sync Hub (Eliminate Redundant Menus & Screens)

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking) after Pass 18 is merged and green. Attach the updated `HANDOFF.md`.

## Why This Pass Exists

Right now Are.na integration is fragmented across **4 overlapping surfaces** totaling **4,200+ lines** of duplicated status banners, menus, and forms:
* `/bridge` (`src/components/BridgeWorkspace.tsx`, 1,327 lines) — URL/user inspector, mirror controls, rate limits, job queue.
* `/settings/sync` (`src/components/SyncSettingsWorkspace.tsx`, 1,940 lines) — PAT/OAuth auth, channel sync modes, quota pruner, conflicts, sync runs, plus `DiscoveryCacheSettingsPanel.tsx` (631 lines).
* `src/components/TopBar.tsx` — exposes separate links to `/bridge`, `/settings`, AND `/settings/sync`, bouncing users between screens for related Are.na tasks.
* `src/components/ArenaConnectModal.tsx` — repeats PAT connection and sync controls.

## Objective

Read `HANDOFF.md` first, then unify `/bridge` and `/settings/sync` into **one clean, Are.na-minimalist hub at `/bridge`** (`ArenaHubWorkspace.tsx`), redirect `/settings/sync` cleanly into `/bridge?tab=sync`, surface the Pass 18 ownership & own-blocks-only quota clarity directly in the hub, and prune redundant navigation links across `TopBar.tsx` and workspace components.

## Deliverables

1. **Single Unified Are.na Hub at `/bridge` (`src/components/ArenaHubWorkspace.tsx`, `src/app/bridge/page.tsx`)**
   * Match Are.na's quiet monochrome aesthetic (`px-[65px] py-[35px] max-[520px]:p-[15px]`, `1px` `border-arena-border` hairlines, zero nested card-in-card clutter).
   * **Compact Top Status Strip (1 clean row, wraps gracefully on mobile):**
     * Breadcrumb title: `loc.al / Are.na` (matching Pass 17's Are.na header scale).
     * Live status pills: connection status (`@handle` or `Not connected`), **Your online blocks** quota (`ownedOnlineCount / onlineBlockCap` — strictly your own authored blocks from Pass 18, never inflated by other users' synced blocks), live `X-RateLimit` remaining, and a single primary **`Sync Now`** button (with inline spinner + last-run summary).
   * **3 Focused Hairline Tabs (controlled via `?tab=browse|sync|storage`, auto-selecting `browse` whenever `?q=` is present):**
     1. **`Browse & Mirror` (`tab=browse`):**
        * Clean search/inspect input (accepts Are.na URL, channel slug, block ID, or `@username`).
        * Remote channel/user/block preview grid with 1-click **`Mirror`** / **`Connect →`** (mirroring external channels under their real Are.na owner's account from Pass 18).
        * Collapsible **Active Jobs** strip (shown **only** when mirror/push jobs are active or recently failed; no empty boilerplate box).
     2. **`Sync & Accounts` (`tab=sync`):**
        * **Are.na Account Connection:** Inline PAT / OAuth connect & disconnect panel (collapsed to a single compact status row when already connected, expandable via `"Manage token"`).
        * **Two Clean Channel Sections (strictly separated by ownership from Pass 18):**
          * **My Synced Channels** (`ownerId === currentUser.id`): per-channel sync mode selector (`pull_mirror` / `bidirectional` / `disabled`), last synced timestamp, and shield toggle.
          * **Followed / Other Users' Synced Channels** (`ownerId !== currentUser.id`): read-only mirror rows showing the real Are.na owner (`@handle` linking to `/[ownerUsername]`), visibility icon, and `"Pause mirror"` / `"Remove mirror"` actions (never showing bidirectional push or quota pruning controls).
        * **One-Click Ownership Repair Utility:** Quiet `"Repair attribution"` button calling `POST /api/sync/repair-ownership` with inline result summary (`channelsRepaired`, `blocksRepaired`).
        * **Conflicts & Recent Runs:** Conflicts section renders **only** when `conflicts.length > 0`; recent sync runs capped to a compact 5-row list with `"Show more"`.
     3. **`Quota & Cache` (`tab=storage`, also supports `#discovery-cache`):**
        * **Online Auto-Pruning Policy (Your Authored Blocks Only):** Clear summary showing `Your online blocks: X / 200` alongside a quiet note (`Other users' synced blocks: Y — excluded from quota & pruning`), high-water / low-water thresholds, Shielded count, Dry-Run preview (listing only your own eligible blocks), and Run Prune button.
        * **Discovery Cache & Feeds:** Embeds the streamlined `DiscoveryCacheSettingsPanel` (10 GB LRU budget bar, recency half-life setting, optional Miniflux RSS toggle, Clear Cache button) without duplicate outer borders or headers.

2. **Clean Route Redirect & Menu Pruning (`src/app/settings/sync/page.tsx`, `src/components/TopBar.tsx`, `src/components/SettingsWorkspace.tsx`, `src/components/ArenaConnectModal.tsx`)**
   * **`src/app/settings/sync/page.tsx`:** Replace the separate 1,940-line page with a server-side `redirect("/bridge?tab=sync")` so all legacy bookmarks and external links land seamlessly in the unified hub (never 404).
   * **`src/components/TopBar.tsx`:** Remove the redundant `/settings/sync` menu item from both desktop and mobile menus. Keep navigation minimal:
     * `Feed` (`/`) · `Explore` (`/?mode=discovery`) · `Are.na` (`/bridge`) · `Settings` (`/settings` — Theme, Profile, Account, Local API Key only).
   * **Update internal links** in `ArenaConnectModal.tsx`, `ChannelHeader.tsx`, `DiscoveryFeedPanel.tsx`, `NotificationsWorkspace.tsx`, `SettingsWorkspace.tsx`, and `SetupWorkspace.tsx` to point directly to `/bridge?tab=sync` or `/bridge?tab=storage`.
   * Keep `ArenaConnectModal.tsx` as a lightweight quick-connect / quick-sync popover from Feed & Explore, linking to `/bridge?tab=sync` for advanced controls instead of duplicating forms.
   * Delete unused dead code left over from the old split `BridgeWorkspace.tsx` / `SyncSettingsWorkspace.tsx` once migrated into `ArenaHubWorkspace.tsx` (keep thin re-exports only if imported by tests).

## Verification & Handoff

* Verify in the live preview at **375px, 768px, and 1280px**:
  1. Navigating to `/settings/sync` cleanly redirects to `/bridge?tab=sync`.
  2. `/bridge` renders all 3 tabs (`Browse & Mirror`, `Sync & Accounts`, `Quota & Cache`) with zero horizontal overflow and zero duplicate status banners.
  3. `Sync & Accounts` cleanly separates **My Synced Channels** from **Followed / Other Users' Synced Channels**, and `Quota & Cache` reflects only your own authored blocks against the 200-block cap.
  4. `/bridge?q=@username` or `/bridge?q=<channel-url>` opens directly on `Browse & Mirror` and loads results immediately.
  5. `TopBar` and `SettingsWorkspace` contain no duplicate Bridge vs. Sync menu items.
* Run `./node_modules/.bin/tsc --noEmit`, `bun test src/lib/*.test.ts`, `eslint .`, and `node scripts/run-next-build.mjs`, showing exact outputs.
* Update `HANDOFF.md` with Pass 19 completion status.