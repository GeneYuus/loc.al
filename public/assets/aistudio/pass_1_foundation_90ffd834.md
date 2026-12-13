# Pass 1 — Local.na Foundation, Official Are.na Tokens/Icons & PostgreSQL 17 Schema

> **AI Studio Setup:** Select **Gemini 4 Neon** (`high` thinking, default temperature) and **Next.js** framework. Paste the System Instructions first, then run this Pass 1 prompt in a fresh chat.

## Objective

Scaffold **Local.na** on Next.js (App Router, TypeScript, Tailwind CSS v4, `output: 'standalone'`), wired to Are.na's official [`@aredotna/tokens`](https://www.npmjs.com/org/aredotna) and [`@aredotna/icons`](https://github.com/aredotna/icons) packages, PostgreSQL 17 via Drizzle ORM, content-addressed local disk storage, and a live `/api/health` route.

## Deliverables

1. **Dependencies & Official Are.na Design System**
   - Install `@aredotna/tokens`, `@aredotna/icons`, `drizzle-orm`, `drizzle-kit`, `pg`, `@types/pg`, `sharp`, and Tailwind CSS v4.
   - Inspect `node_modules/@aredotna/tokens` and `node_modules/@aredotna/icons` before writing imports so every export path and token name matches the published package exactly.
   - Configure `next.config.ts` with `output: 'standalone'` and `images: { unoptimized: true }`.
   - Wire `@aredotna/tokens` into `src/app/globals.css` with light/dark monochrome support, 1:1 square block grid utilities, 1px hairline borders, and semantic channel visibility tokens (`open`, `closed`, `private`).
   - Create a thin typed icon wrapper at `src/components/ArenaIcon.tsx` re-exporting verified icons from `@aredotna/icons`.

2. **PostgreSQL 17 Schema & Startup Migration (`src/db/schema.ts`, `src/db/index.ts`, `src/db/migrate.ts`)**
   - Implement these exact tables in Drizzle ORM (PostgreSQL 17):
     - `users`: `id` (uuid pk), `username` (unique text), `full_name`, `avatar_path`, `is_local_owner` (bool), `arena_user_id` (bigint unique), `created_at`.
     - `channels`: `id` (uuid pk), `owner_id` (fk `users`), `slug` (unique text), `title`, `description_md`, `visibility` (`open` | `closed` | `private`), `arena_channel_id` (bigint unique), `arena_slug`, `bridge_sync_mode` (`none` | `pull_mirror` | `bidirectional`), `last_synced_at`, `created_at`, `updated_at`.
     - `blocks`: `id` (uuid pk), `author_id` (fk `users`), `type` (`Image` | `Text` | `Link` | `Attachment` | `Media` | `Channel`), `origin` (`local` | `arena_bridged`), `title`, `description_md`, `content_md`, `source_url`, `embed_html`, `alt_text`, `local_file_path`, `thumb_file_path`, `mime_type`, `file_size_bytes` (bigint), `width` (int), `height` (int), `linked_channel_id` (fk `channels`), `arena_block_id` (bigint unique), `arena_source_url`, `arena_snapshot_json` (jsonb), `search_tsv` (generated `tsvector` GIN index across `title`, `description_md`, `content_md`, `alt_text`), `created_at`, `updated_at`.
     - `connections`: `id` (uuid pk), `channel_id` (fk `channels`), `block_id` (fk `blocks`), `connected_by_id` (fk `users`), `position` (double precision for fractional indexing), `is_pinned` (bool), `arena_connection_id` (bigint unique), `connected_at`, unique `(channel_id, block_id)`.
     - `comments`: `id` (uuid pk), `block_id` (fk `blocks`), `author_id` (fk `users`), `body_md`, `arena_comment_id` (bigint unique), `created_at`.
   - Include an idempotent default local owner seed (`is_local_owner = true`) so single-user self-hosting works immediately on first boot.

3. **SHA-256 Content-Addressed Media Store (`src/lib/storage.ts`)**
   - Root at `process.env.MEDIA_ROOT || '/data/media'`.
   - Store originals at `sha256/<2-char-prefix>/<sha256>.<ext>` (deduplicating identical uploads/mirrors automatically).
   - Validate uploaded file magic bytes before writing (allow PNG, JPEG, WebP, GIF, SVG sanitized, PDF, MP4, MP3, plain text/Markdown).
   - Generate WebP thumbnails (`max 600px` longest edge) via `sharp` into `thumbs/<2-char-prefix>/<sha256>.webp`.

4. **Health Endpoint (`src/app/api/health/route.ts`)**
   - Execute `SELECT 1` against PostgreSQL and return HTTP 200 `{ status: "ok", db: "connected" }` (or HTTP 503 with error details on failure).

## Verification & Handoff

- Run TypeScript typecheck (`npx tsc --noEmit`) and production build (`npm run build`), fixing any errors.
- Report exact command outputs (do not claim success without running them).
- Write `HANDOFF.md` at the repo root listing: (1) files created, (2) verified `@aredotna/tokens` and `@aredotna/icons` exports, (3) DB schema & storage APIs, and (4) any deferred items for Pass 2.
