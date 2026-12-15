# Pass 26 — Are.na Timestamp Fidelity & Local Mirror Timestamp Separation

## Priority & Scope
**Data-integrity & chronology pass (runs immediately after Pass 25).** Fixes the sync/bridge timestamp bug where Are.na items and connections were stamped with the local sync clock (`now`) instead of when they were actually added on Are.na. Separates **canonical Are.na chronology** (`connectedAt`, `createdAt`, `updatedAt`) from the **secondary `loc.al` mirror/addition timestamp** (`localAddedAt`), repairs already-synced rows idempotently, and preserves bidirectional push detection without false pushes.

---

## Root Causes Verified in Current Codebase (`4ed4e45`)
1. **Missing Are.na `connection.connected_at` on Sync/Bridge:**
   - Are.na API v3 returns `EmbeddedConnection.connected_at` (ISO-8601) on every item in `channels.contents`.
   - `src/lib/arena-bridge-core.ts` (`mirrorAndUpsertArenaBlock`) and `src/lib/sync-engine.ts` (`pullSingleRemoteBlock`) omit `connectedAt` on `connections` insert/update, causing Postgres to default `connections.connected_at` to `now()` (sync time).
   - `normalizeRemoteBlock` / `normalizeRemoteChannel` omit `createdAt` and `connectedAt`, so `src/lib/demo-store.ts` falls back to `remote.updatedAt || nowIso` for `createdAt` and `connectedAt`.
2. **Sync Clock Overwriting `updatedAt`:**
   - `arena-bridge-core.ts` and `sync-engine.ts` write `blocks.updatedAt = now` and `channels.updatedAt = now` (or `Math.max(Date.now(), remoteUpdatedMs)`) during pull/mirror, erasing true Are.na modification times.
3. **No Separate `loc.al` Addition Timestamp:**
   - `channels`, `blocks`, and `connections` lack a distinct `local_added_at` column to track when an item was added/mirrored into `loc.al` separately from its Are.na origin timestamps.
4. **Downstream Impact:**
   - Home Feed grouping (`feed-grouping.ts`), Channel `Newest`/`Oldest` sort (`ChannelWorkspace.tsx`), Table `Connected` column (`ChannelTableView.tsx`), Lightbox `Added`/`Modified` rows (`BlockLightbox.tsx`), and Oldest-First Quota Pruning (`quota-pruner.ts`) all depend on `connections.connectedAt`, `blocks.createdAt`, and `blocks.updatedAt`.

---

## Required Changes

### 1. Canonical Timestamp Helper (`src/lib/arena-timestamps.ts`)
Create a pure, tested module `src/lib/arena-timestamps.ts`:
- `parseArenaTimestamp(value: string | Date | null | undefined): Date | null` — parses valid ISO-8601 strings or `Date` instances; returns `null` for empty, invalid, or `<= 0` epoch values.
- `resolveCanonicalConnectionTime(params: { remoteConnectedAt?: string | Date | null; remoteBlockCreatedAt?: string | Date | null; remoteBlockUpdatedAt?: string | Date | null; existingConnectedAt?: Date | null; fallbackNow?: Date }): Date`
  - Strict precedence: `remoteConnectedAt` (`item.connection?.connected_at`) -> `remoteBlockCreatedAt` -> `remoteBlockUpdatedAt` -> `existingConnectedAt` -> `fallbackNow ?? new Date()`.
- `resolveCanonicalBlockTimestamps(params: { remoteCreatedAt?: string | Date | null; remoteUpdatedAt?: string | Date | null; existingCreatedAt?: Date | null; existingUpdatedAt?: Date | null; fallbackNow?: Date }): { createdAt: Date; updatedAt: Date }`
  - `createdAt`: `remoteCreatedAt` -> `existingCreatedAt` -> `remoteUpdatedAt` -> `fallbackNow`.
  - `updatedAt`: `remoteUpdatedAt` -> `remoteCreatedAt` -> `existingUpdatedAt` -> `fallbackNow`.
- `resolveCanonicalChannelTimestamps(params: { remoteCreatedAt?: string | Date | null; remoteUpdatedAt?: string | Date | null; existingCreatedAt?: Date | null; existingUpdatedAt?: Date | null; fallbackNow?: Date }): { createdAt: Date; updatedAt: Date }`
  - Same strict precedence; **never** clamps `updatedAt` upward to `Date.now()`.

### 2. Schema, Idempotent Migration & Types (`src/db/schema.ts`, `src/db/migrate.ts`, `src/types/local.ts`)
- Add a secondary, less-important timestamp column **`localAddedAt: timestamp("local_added_at", { withTimezone: true }).notNull().defaultNow()`** to:
  - `channels` (`local_added_at`)
  - `blocks` (`local_added_at`)
  - `connections` (`local_added_at`)
- Add idempotent DDL in `src/db/migrate.ts`:
  - `ALTER TABLE channels ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`
  - `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`
  - `ALTER TABLE connections ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`
- Expose optional `localAddedAt?: string | null` on `ChannelSummary`, `BlockSummary`, and `ConnectionWithBlock` in `src/types/local.ts`, and include `createdAt: string | null` on `BridgeRemoteChannelPreview` and `createdAt: string | null`, `connectedAt: string | null` on `BridgeRemoteBlockPreview`.

### 3. Fix Postgres Bridge & Sync Pipelines (`src/lib/arena-bridge-core.ts`, `src/lib/sync-engine.ts`)
- **`src/lib/arena-bridge-core.ts`:**
  - In `normalizeRemoteChannel`: include `createdAt: channel.created_at ?? null`, `updatedAt: channel.updated_at`.
  - In `normalizeRemoteBlock`: include `createdAt: block.created_at ?? null`, `updatedAt: block.updated_at`, `connectedAt: block.connection?.connected_at ?? null`.
  - In `mirrorAndUpsertArenaBlock`:
    - Accept `connectedAt?: string | Date | null` in options (defaulting to `options.prefetchedBlock?.connection?.connected_at ?? null`).
    - On `blocks` insert: set `createdAt` & `updatedAt` via `resolveCanonicalBlockTimestamps(...)`, and `localAddedAt: now`.
    - On `blocks` update: set `updatedAt` to `resolveCanonicalBlockTimestamps(...).updatedAt` (NEVER `now`), update `createdAt` if `remoteBlock.created_at` is valid, and **never** overwrite `localAddedAt`.
    - Store `created_at: remoteBlock.created_at ?? null` and `updated_at: remoteBlock.updated_at ?? null` inside `arenaSnapshotJson`.
    - On `connections` insert (both fast path and normal path): set `connectedAt: resolveCanonicalConnectionTime(...)` and `localAddedAt: now`.
    - On `connections` conflict update: if an authentic `remoteConnectedAt` is present, update `connectedAt` to that exact Are.na timestamp (automatically repairing previously sync-stamped connections!) while leaving `localAddedAt` untouched.
    - Remove the `db.update(channels).set({ updatedAt: now })` mutations inside `mirrorAndUpsertArenaBlock` when mirroring from Are.na (only bump `channels.updatedAt = now` when a user explicitly performs a local connect action via UI/API).
  - In `syncArenaChannelToLocal`:
    - Pass `connectedAt: item.connection?.connected_at ?? null` into `mirrorAndUpsertArenaBlock`.
    - On channel insert/update: set `createdAt` & `updatedAt` via `resolveCanonicalChannelTimestamps(...)`, set `localAddedAt: now` on insert only, and at sync completion set `lastSyncedAt: syncedAt` **without** overwriting `channels.updatedAt` with `syncedAt`.
- **`src/lib/sync-engine.ts`:**
  - Pass `connectedAt: item.connection?.connected_at ?? null` from `channels.contents` into `pullSingleRemoteBlock`.
  - In `pullSingleRemoteBlock`:
    - Preserve `createdAt` and `updatedAt` via `resolveCanonicalBlockTimestamps(...)` on insert and clean synced updates (only use `now` when recording a local conflict). Store `created_at` and `updated_at` in `arenaSnapshotJson`. Set `localAddedAt: now` on insert only.
    - On `connections` insert: set `connectedAt: resolveCanonicalConnectionTime(...)` and `localAddedAt: now`.
    - On `connections` update: when `existingConn.syncState !== "pending_push"` and a valid `remoteConnectedAt` is present, set `connectedAt` to `remoteConnectedAt` (preserving `localAddedAt`).
  - In channel pull loop: preserve `remoteChannel.created_at` and `remoteChannel.updated_at` on channel insert/update (never `updatedAt: now`); set `lastSyncedAt = new Date(Math.max(Date.now(), remoteUpdatedMs))`.
  - **Bidirectional Push Safety Check:** Verify `sync-engine.ts` push detection (`!ch.lastSyncedAt || ch.updatedAt > ch.lastSyncedAt`):
    - Because pull sets `ch.updatedAt = remoteChannel.updated_at` and `ch.lastSyncedAt = max(now, remoteUpdatedMs)`, pulled channels always satisfy `ch.updatedAt <= ch.lastSyncedAt` (zero false pushes).
    - Local edits (`PATCH /api/channels/[slug]`, local block add/connect/reorder) continue setting `ch.updatedAt = now > ch.lastSyncedAt`, triggering push cleanly.

### 4. Fix Demo Store & Demo Sync Parity (`src/lib/demo-store.ts`, `src/lib/demo-arena-sync.ts`)
- Add `localAddedAt?: string` to `DemoChannel`, `DemoBlock`, and `DemoConnection`.
- In `upsertDemoArenaChannelAndBlocks`:
  - Set `demoChannel.createdAt = input.channel.createdAt || input.channel.updatedAt || nowIso`, `demoChannel.updatedAt = input.channel.updatedAt || nowIso`, and `demoChannel.localAddedAt = demoChannel.localAddedAt ?? nowIso`.
  - Set `demoBlock.createdAt = remote.createdAt || remote.updatedAt || nowIso`, `demoBlock.updatedAt = remote.updatedAt || nowIso`, and `demoBlock.localAddedAt = demoBlock.localAddedAt ?? nowIso`.
  - Set `conn.connectedAt = remote.connectedAt || remote.createdAt || remote.updatedAt || nowIso` on insert AND repair `existingConn.connectedAt` when `remote.connectedAt` is present, while preserving `existingConn.localAddedAt`.
- Expose `localAddedAt` in `toChannelSummary`, `toBlockSummary`, and `ConnectionWithBlock` builders (and Postgres `/api/feed`, `/api/channels/[slug]`, `/api/blocks/[id]` routes).

### 5. Idempotent Timestamp Repair for Already-Synced Rows
- Add `repairSyncedTimestamps` (Postgres in `arena-bridge-core.ts` + Demo in `demo-store.ts`), invoked automatically at the end of pull sync alongside `repairSyncedOwnership`:
  - Backfills `blocks.createdAt` and `blocks.updatedAt` from `arenaSnapshotJson.created_at` / `arenaSnapshotJson.updated_at` whenever stored DB timestamps differ from the snapshot's canonical Are.na timestamps and `syncState === "synced"`.
  - During `pull` / `syncArenaChannelToLocal`, if a channel has synced connections whose `connectedAt` matches the channel's `lastSyncedAt` within 2 minutes (or on `forceFull`), allow connection `connectedAt` refresh from Are.na `item.connection.connected_at` even on already-mirrored blocks (fast path) without re-downloading media files.

### 6. Quiet, Accurate UI Display (`BlockLightbox.tsx`, `ChannelTableView.tsx`)
- **Primary chronology everywhere:**
  - Home Feed grouping (`feed-grouping.ts`), Channel `Newest`/`Oldest` sort (`ChannelWorkspace.tsx`), Table `Connected` column (`ChannelTableView.tsx`), and Oldest-First Pruner (`quota-pruner.ts`) use canonical `connectedAt` (Are.na's `connected_at` for Are.na items; local creation time for `local_only` items).
- **`BlockLightbox.tsx` metadata panel:**
  - `Added`: shows canonical Are.na creation/connection timestamp (`displayDate` with full date tooltip).
  - `Modified`: shows canonical `block.updatedAt` (no longer inflated to sync time).
  - Secondary `loc.al` timestamp: **only** when `block.origin === "arena_bridged"` and `block.localAddedAt` is present and differs from `Added` by `> 5 minutes`, render one quiet, de-emphasized metadata row (`Mirrored` -> `formatRelativeAge(block.localAddedAt)` in `text-[0.72rem] text-arena-fg-muted/75 arena-mono-axis`, full date in `title`). Do **not** clutter grid cards or feed rows with `localAddedAt`.

---

## Verification Checklist
1. Add `src/lib/pass26.test.ts` (`node:test`) verifying:
   - `resolveCanonicalConnectionTime` prioritizes Are.na `connection.connected_at` over block `created_at` / `updated_at` and never returns `now` when an Are.na timestamp is provided.
   - `resolveCanonicalBlockTimestamps` and `resolveCanonicalChannelTimestamps` preserve historical Are.na `created_at` and `updated_at` instead of stamping sync `now`.
   - Bidirectional push gate (`ch.updatedAt > ch.lastSyncedAt`) does **not** false-trigger after a pull sets historical `ch.updatedAt` and current `lastSyncedAt`, and **does** trigger after a local edit updates `ch.updatedAt = now`.
   - Demo store `upsertDemoArenaChannelAndBlocks` preserves `remote.connectedAt`, `remote.createdAt`, and `remote.updatedAt` separately from `localAddedAt`, and repairs an existing sync-stamped connection on re-sync without mutating `localAddedAt`.
   - `src/db/schema.ts` and `src/db/migrate.ts` define `local_added_at` on `channels`, `blocks`, and `connections`.
2. Run `./node_modules/.bin/tsc --noEmit`, `bun test --conditions=react-server src/lib/*.test.ts`, `npm run lint`, and `npm run build` — all green.
3. Update `HANDOFF.md` with Pass 26 summary and exact verification outputs.
