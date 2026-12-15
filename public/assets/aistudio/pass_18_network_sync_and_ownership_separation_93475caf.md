# Pass 18 — Other Are.na Users' Account-Owned Sync, Ownership Repair, Quota Fix & Usability Separation

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking) after Pass 17 is merged and green. Attach the updated `HANDOFF.md`.

## Verified Root Causes in `GeneYuus/loc.al`

Direct code audit pinpointed **exact lines** causing other Are.na users' channels and blocks to be forced under your own account and miscounted against your quota:

1. **`src/lib/sync-engine.ts:1019`**: `ownerId: params.userId` hardcodes every newly synced Are.na channel to the signed-in user instead of resolving the real Are.na channel owner via `upsertRemoteAuthor(remoteChannel.owner ?? remoteChannel.user, params.userId)`.
2. **`src/lib/demo-store.ts:2354` & `2398`**: `upsertDemoArenaChannelAndBlocks()` hardcodes `ownerId: store.user.id` on every synced channel AND `authorId: store.user.id` on every synced block — even while saving `authorUsername: remote.authorSlug` on line `2399`.
3. **High-water quota counts other users' blocks (`src/lib/quota-pruner.ts:762–770, 817` & `src/app/api/sync/quota/route.ts:30–32`)**:
   * `loadUserQuotaContext()` filters ONLY by `eq(channels.ownerId, userId)` — it never filters by `eq(blocks.authorId, userId)`! As a result, other Are.na users' blocks connected into your channels (and other users' channels previously forced under your `ownerId`) inflate `activeOnlineLocalCount`, trigger false high-water warnings, and enter the auto-prune candidate queue.
   * In demo mode, `src/app/api/sync/quota/route.ts:30–32` sets `activeOnlineLocalCount: stats.syncedBlocks`, which counts ALL synced blocks across all authors instead of only the signed-in user's own authored blocks.
4. **No separate remote user records in demo store (`src/lib/demo-store.ts`)**: Demo mode only stores a single `store.user` instead of a `remoteUsers[]` list for other Are.na accounts (`/[remoteSlug]`).
5. **Missing sync of other Are.na users' content & no UI/API ownership gate**: `BlockLightbox.tsx` (lines `965`, `1506`, `1534`) shows `Edit`, `Shield`, and `Delete` on ANY non-ephemeral block, and `src/app/api/feed/discovery/route.ts` mixes your own `local_vault` blocks into Explore.

## Objective

Read `HANDOFF.md` first, then:
1. Ensure **every synced Are.na channel and block belongs to its actual Are.na author's own user account** (`/[arena-slug]`), NEVER forced under your account.
2. Add an **idempotent backfill & repair migration** that fixes **all currently synced channels and blocks** already sitting under your account in both PostgreSQL and `.loc-al-demo/`.
3. Fix the **high-water online quota & auto-pruner** so it counts and prunes **ONLY your own authored blocks** (`eq(blocks.authorId, userId)`), strictly excluding other Are.na users' blocks.
4. Sync content from **other Are.na users** (`/v3/me/feed` + `/v3/me/following`) under their own accounts (AUP-compliant, on-demand) and enforce strict **access & usability separation** across API and UI.

## Deliverables

1. **Assign Synced Channels & Blocks to Their Real Are.na Owner Accounts (`src/lib/sync-engine.ts`, `src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`)**
   * **PostgreSQL (`src/lib/sync-engine.ts`):**
     * At line `1019`, resolve `channelOwnerId = await upsertRemoteAuthor(remoteChannel.owner ?? remoteChannel.user, params.userId)`.
       * If `remoteChannel.owner.id === myArenaUserId`, return `params.userId` (your account).
       * Otherwise, upsert that Are.na user's dedicated `users` row (`isLocalOwner: false`, `arenaUserId`, `username: remoteSlug`, `fullName: remoteName`) so the channel lives at `/[remoteSlug]/[channel-slug]` under **their** account, NOT yours.
     * Verify `upsertRemoteAuthor` (lines `322–375`) returns `params.userId` whenever `embeddedUser.id === myArenaUserId` so your own Are.na blocks never create a duplicate shadow user, while every other Are.na user always gets their own `users` row.
   * **Preview Demo Store (`src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`):**
     * Add `remoteUsers: DemoUser[]` to the demo store (backwards-compatible with existing `.loc-al-demo/store.json`) plus `upsertDemoRemoteUser({ arenaUserId, slug, name, myArenaUserId, myArenaSlug })`.
     * In `upsertDemoArenaChannelAndBlocks()` (lines `2354` and `2398`), assign `demoChannel.ownerId` from `input.channel.owner` and `demoBlock.authorId` from `remote.authorSlug` / `remote.authorName` / `remote.arenaAuthorId` — NEVER forcing `store.user.id` when the Are.na owner/author is another user.
     * Ensure `/api/users/[username]` and `/[username]` resolve both `store.user` and `remoteUsers[]`.

2. **Idempotent Backfill & Repair for Currently Synced Content (`src/lib/ownership-repair.ts`, `src/app/api/sync/repair-ownership/route.ts`)**
   * Create `src/lib/ownership-repair.ts` with `repairSyncedOwnership()` that runs **automatically once on startup / after sync** AND via `POST /api/sync/repair-ownership` (plus a `"Repair attribution"` button in Sync settings):
     * **PostgreSQL:** Scan all `channels` with `arenaChannelId IS NOT NULL` where `ownerId === currentUserId` and all `blocks` with `origin = 'arena_bridged'` (or `arenaBlockId IS NOT NULL`) where `authorId === currentUserId`. Whenever stored snapshot/Are.na metadata shows a different `arenaUserId` than `myArenaUserId`, upsert that remote user and re-parent `channels.owner_id` / `blocks.author_id` away from your account.
     * **Demo Store (`.loc-al-demo/store.json`):** On `ensureDemoStoreLoaded()`, re-parent any existing channel or `arena_bridged` block whose `authorUsername` / `ownerUsername` does not match `store.user.username` or the connected `arenaUsername` to its own `remoteUsers` entry and persist immediately.
     * Return `{ channelsRepaired, blocksRepaired, remoteUsersCreated }`.

3. **Fix High-Water Quota & Auto-Pruner Scope (`src/lib/quota-pruner.ts`, `src/app/api/sync/quota/route.ts`, `src/lib/demo-store.ts`)**
   * **PostgreSQL (`src/lib/quota-pruner.ts`):**
     * In `loadUserQuotaContext()` (lines `762–770`), add `eq(blocks.authorId, userId)` to the `where(...)` clause alongside `eq(channels.ownerId, userId)` so **ONLY blocks authored by `userId` in `userId`'s own synced channels** are counted toward `activeOnlineLocalCount` or eligible for auto-pruning.
     * Compute `activeOnlineLocalCount` as the count of **distinct** `blockId`s authored by `userId` (`new Set(candidatesOrderedOldestFirst.map((c) => c.blockId)).size`) rather than raw duplicate connection rows, so connecting one of your blocks to 3 channels never triple-counts it against your 200-block cap.
     * Add an explicit defensive guard inside `evaluatePruneSafetyGate()` rejecting any candidate where `candidate.blockAuthorId !== userId` with a clear skip reason (`not_authored_by_user`), guaranteeing other Are.na users' blocks can never be pruned or counted.
   * **Demo Mode (`src/app/api/sync/quota/route.ts`, `src/lib/demo-store.ts`):**
     * Compute `ownedSyncedBlocks` (blocks where `b.authorId === store.user.id && b.origin === "arena_bridged" && b.syncState !== "archived_local_only"`) separately from `externalSyncedBlocks`, and feed **only `ownedSyncedBlocks`** into `activeOnlineLocalCount` / `effectiveOnlineCount` and high-water math.

4. **On-Demand Sync of Other Are.na Users' Followed Channels & Feed (`src/lib/sync-engine.ts`, `src/lib/demo-arena-sync.ts`, `src/app/api/feed/discovery/load-more/route.ts`)**
   * During user-initiated sync and `"Load more"` pagination:
     * Pull both `client.me.feed({ limit: 30, next })` AND `client.me.following({ per: 20 })` (bounded to top 6 recently updated followed channels per user-triggered sync, strictly rate-limited via `arena-ratelimit.ts`).
     * Filter out `actor.id === myArenaUserId` for the **Network (Other Users)** stream.
     * Sync followed channels by other Are.na users under **their own** remote user account (`ownerId = remoteOwnerId`, `bridgeSyncMode = "pull_mirror"`), and cache viewed feed blocks in `discovery_items` (`source = 'arena_view_cache'`).
   * **AUP Compliance:** Keep all Are.na network fetches strictly triggered by explicit user actions — never unattended background scraping.

5. **Strict Access & Usability Separation (`src/lib/types.ts`, `src/app/api/blocks/[id]/route.ts`, `src/app/api/channels/[slug]/route.ts`, `src/app/api/feed/discovery/route.ts`, `src/components/BlockLightbox.tsx`, `src/components/ProfileWorkspace.tsx`, `src/components/HomeWorkspace.tsx`, `src/components/DiscoveryFeedPanel.tsx`)**
   * Add explicit ownership & capability metadata (`ownership: "mine" | "external_arena" | "other_local_user"`, `canEdit`, `canDelete`, `canShield`, `canPushToArena`) to `BlockDetail` / `BlockSummary`.
   * **Server-side enforcement (both PostgreSQL and Demo Mode):**
     * `PATCH`/`DELETE /api/blocks/[id]`: return `403 Forbidden` whenever `ownership !== "mine"`.
     * `PATCH`/`DELETE /api/channels/[slug]`: return `403 Forbidden` when `channel.ownerId !== actor.id`.
     * `POST`/`DELETE /api/connections`: allowed when connecting/disconnecting any visible block (including other Are.na users' blocks) into/out of **your own** channels.
   * **UI Separation:**
     * **`BlockLightbox.tsx`:** Gate `Edit`, `Shield`, `Push`, and `Delete` strictly on `block.canEdit` / `block.canShield` / `block.canPushToArena` / `block.canDelete`. For external Are.na blocks, display `Created by @[author] on Are.na · Read-only source` while keeping **`Connect →`**, **Comments**, **Open on Are.na ↗**, and **Disconnect from my channel** fully usable.
     * **`ProfileWorkspace.tsx` (`/[username]`):** Show ONLY channels owned by that user (`ownerId === profileUser.id`) and separate **`My Blocks`** (`ownership === "mine"`) from **`Collected`** (other users' blocks connected into your channels).
     * **`HomeWorkspace.tsx` & `DiscoveryFeedPanel.tsx`:** Feed filters `All` · `Network (Other Users)` · `My Activity`; Explore (`GET /api/feed/discovery?scope=network|mine|all`) defaults to `scope=network` (excluding your own created blocks, with an optional `"Include my blocks"` toggle).

## Verification & Handoff

* Add unit tests in `src/lib/pass18.test.ts` covering:
  1. `upsertDemoArenaChannelAndBlocks` and `sync-engine` assigning other Are.na users' channels and blocks to their own remote user IDs.
  2. `repairSyncedOwnership()` idempotently re-parenting already-synced external channels/blocks out from under the primary owner.
  3. **High-water quota exclusion:** `loadUserQuotaContext` / `evaluatePruneSafetyGate` / demo `/api/sync/quota` counting ONLY distinct blocks authored by `userId` and strictly excluding other Are.na users' blocks (even when connected inside `userId`'s channels).
  4. `PATCH`/`DELETE` returning `403` for external Are.na blocks/channels while `POST`/`DELETE /api/connections` succeeds on your own channels.
  5. `GET /api/feed/discovery?scope=network` excluding your own created blocks.
* Run `./node_modules/.bin/tsc --noEmit`, `bun test src/lib/*.test.ts`, `eslint .`, and `node scripts/run-next-build.mjs`, showing exact outputs.
* Update `HANDOFF.md` with Pass 18 completion status.