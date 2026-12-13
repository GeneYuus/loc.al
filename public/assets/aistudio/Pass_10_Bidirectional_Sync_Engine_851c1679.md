# Pass 10 — Bidirectional Account Sync & Archive-First Local Vault

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking; use `xhigh` if debugging sync conflict edge cases). Ensure `HANDOFF.md` from Pass 9 is in the project.

## Objective

Read `HANDOFF.md` first, then build a **per-user bidirectional sync engine** between each connected user's Are.na account and their local PostgreSQL + `/data/media` database—preserving every remote block and media file permanently locally even if it is later removed or pruned online.

## Deliverables

1. **Sync State & Ledger Schema (`src/db/schema.ts` + migration)**
   - Add `sync_state` enum (`local_only` | `synced` | `pending_push` | `archived_local_only` | `conflict`) and `local_verified_sha256` (text) + `online_pruned_at` (timestamptz) + `protect_from_prune` (bool default `false`) on `blocks` and `connections`, plus `protect_from_prune` on `channels`.
   - Add `sync_runs`: `id` (uuid pk), `user_id` (fk `users`), `direction` (`pull` | `push` | `bidirectional`), `status` (`queued` | `running` | `completed` | `failed`), `channels_synced`, `blocks_pulled`, `blocks_pushed`, `media_archived`, `error_summary`, `started_at`, `finished_at`.

2. **Pull Sync Worker (`sync-user-pull` in `src/worker/index.ts`)**
   - For a user with `arena_credentials`, fetch their channels via `GET /v3/users/{arena_username}/contents?type=Channel&sort=updated_at_desc` (paginated responsibly with pacing delays, respecting `X-RateLimit-*` budgets).
   - For each channel whose remote `updated_at` is newer than local `last_synced_at`, page through `GET /v3/channels/{slug}/contents?sort=position_desc`:
     - Upsert local `blocks` and `connections` (storing `arena_connection_id`, `arena_block_id`, and full `arena_snapshot_json`).
     - Download and SHA-256 verify any `Image` or `Attachment` asset from `images.are.na` into `/data/media` via `src/lib/storage.ts`, recording `local_verified_sha256`.
     - If a previously synced connection disappears on Are.na, **NEVER delete the local block, connection, or media file** — mark the local connection `sync_state = 'archived_local_only'` so the user's local database remains an immutable archive.

3. **Push Sync Worker (`sync-user-push` in `src/worker/index.ts`)**
   - Only runs when the user's `arena_credentials.scope === 'write'`.
   - Triggered automatically (debounced) when the user creates/updates a channel (`bridge_sync_mode = 'bidirectional'`), adds a block, connects an existing block, reorders a connection (`POST /v3/connections/{id}/move`), edits block metadata (`PUT /v3/blocks/{id}`), or posts a comment (`POST /v3/blocks/{id}/comments`).
   - Always pass `silent: true` on background sync writes (`POST /v3/blocks`, `POST /v3/connections`) so sync jobs don't flood the user's Are.na activity feed.
   - For local `Image`/`Attachment` files not yet on Are.na, use the 3-step `uploadFileToArena()` presigned S3 upload flow from Pass 9.
   - **Never re-push** any block or connection where `sync_state === 'archived_local_only'` or `online_pruned_at IS NOT NULL` unless the user explicitly triggers a manual Restore.

4. **Sync Controls & Status API (`/api/sync/trigger`, `/api/sync/status`, Channel Sync Toggle)**
   - Allow per-channel `bridge_sync_mode` (`none` | `pull_mirror` | `bidirectional`) plus a manual **"Sync Account Now"** button and live `sync_runs` history in the UI.
   - Schedule a gentle periodic incremental sync (e.g., every 30 minutes per active user with `bridge_sync_mode != 'none'`) via BullMQ repeatable jobs.

## Verification & Handoff

- Write unit/integration tests verifying:
  1. Remote connection removal transitions local records to `archived_local_only` without deleting local rows or `/data/media` files.
  2. `archived_local_only` records are skipped by `sync-user-push` (no accidental re-upload loops).
  3. Read-only (`scope = 'read'`) tokens cleanly run pull sync while skipping push sync with a clear UI notice.
- Run `npx tsc --noEmit` and `npm run build`, show exact outputs, and update `HANDOFF.md` for Pass 11.
