# Pass 11 — Online Block-Space Auto-Pruner & Permanent Local Vault

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking; `xhigh` recommended for verifying safety gates). Ensure `HANDOFF.md` from Pass 10 is in the project.

## Objective

Read `HANDOFF.md` first, then build the **online block-space auto-pruner**: when a user's online Are.na account approaches its block limit (e.g., 200 blocks on Free tier, configurable per user), automatically remove the **oldest online connections** via `DELETE /v3/connections/{id}` to free up online space—while **guaranteeing every pruned block and its media remain permanently intact in the local PostgreSQL database and `/data/media`**.

## Deliverables

1. **Prune Audit Schema (`src/db/schema.ts` + migration)**
   - Add `prune_audit_log`: `id` (uuid pk), `user_id` (fk `users`), `block_id` (fk `blocks`), `channel_id` (fk `channels`), `arena_block_id` (bigint), `arena_connection_id` (bigint), `verified_sha256` (text), `online_count_before` (int), `online_count_after` (int), `pruned_at` (timestamptz), `restored_at` (timestamptz nullable).

2. **Archive-First Auto-Pruner Engine (`src/lib/quota-pruner.ts` + BullMQ `auto-prune-account` job)**
   - **Hard Safety Gate (NEVER prune unless ALL 4 checks pass):**
     1. User has `auto_prune_enabled = true` and `arena_credentials.scope = 'write'`.
     2. Block metadata, `arena_snapshot_json`, and local connection exist in PostgreSQL.
     3. If the block is `Image` or `Attachment`, `local_file_path` exists on disk under `MEDIA_ROOT` and its live SHA-256 matches `local_verified_sha256` (if not yet mirrored locally, mirror and verify it first before pruning!).
     4. Neither the block, the connection (`is_pinned = false`), nor the parent channel has `protect_from_prune = true`.
   - **Quota Threshold Logic:**
     - Calculate current active online synced count for the user (synced connections with `arena_connection_id IS NOT NULL` and `online_pruned_at IS NULL`, cross-checked with `GET /v3/me` counts).
     - When `active_online_count >= prune_high_water` (default `185` of `200`), select oldest eligible connections ordered by `connected_at ASC` until `active_online_count <= prune_low_water` (default `160`).
     - Delete each selected remote connection via `DELETE /v3/connections/{id}` (paced through Pass 9's `write-minute` and `write-hour` rate limiter). Note: Are.na v3 has no `DELETE /v3/blocks/{id}` endpoint; removing all remote connections frees online channel/block space.
     - Immediately update local connection: `online_pruned_at = now()`, `sync_state = 'archived_local_only'`, and insert a `prune_audit_log` entry. **Never delete the local block, local connection, comments, or `/data/media` file.**
   - **Run automatically** right before/after `sync-user-push` whenever a user adds new blocks to a bidirectional channel, plus on-demand from Settings.

3. **Dry-Run Preview, Shield Toggles & One-Click Restore (`/settings/sync`, `/api/sync/prune/*`)**
   - `GET /api/sync/quota` — Returns current online count, cap, high/low water marks, rate-limit budget remaining, and next eligible prune queue.
   - `POST /api/sync/prune/dry-run` — Returns the exact list of oldest blocks/connections that *would* be pruned online without touching Are.na.
   - `POST /api/sync/prune/run` — Executes a manual prune pass immediately.
   - `POST /api/sync/restore/[connectionId]` — Re-pushes an `archived_local_only` block back to its Are.na channel (uploading local media via presigned S3 if needed) and sets `protect_from_prune = true` so it won't be immediately re-pruned.
   - **UI Controls:**
     - `/settings/sync`: Online block-space meter (`e.g. 174 / 200`), Auto-Prune toggle, editable Cap / High-Water / Low-Water inputs, **Preview Oldest Blocks to Prune (Dry Run)** modal, and Prune Audit Log table.
     - Add a **Shield from Auto-Prune** toggle to `ChannelHeader.tsx` (Channel Settings) and `BlockLightbox.tsx`, plus a subtle **"Archived Locally"** badge with a **"Restore to Are.na"** action on pruned blocks.

## Verification & Handoff

- Write unit tests proving:
  1. Auto-pruner refuses to call `DELETE /v3/connections/{id}` if a block's `/data/media` file is missing or fails SHA-256 verification.
  2. Pinned blocks (`is_pinned = true`) and shielded channels/blocks (`protect_from_prune = true`) are strictly excluded.
  3. Oldest eligible connections are pruned down to `prune_low_water` while 100% of local rows and disk assets remain intact and searchable.
- Run `npx tsc --noEmit` and `npm run build`, show exact outputs, and update `HANDOFF.md` for Pass 12.
