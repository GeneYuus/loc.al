# Pass 3 — Are.na API v3 Bridge (`@aredotna/sdk`) & Local Asset Mirroring

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking; switch to `xhigh` if debugging sync edge cases). Ensure `HANDOFF.md` from Pass 2 is in the project.

## Objective

Read `HANDOFF.md` first, then build the server-side **Are.na API v3** bridge using Are.na's official [`@aredotna/sdk`](https://github.com/aredotna/sdk/blob/main/README.md) and a BullMQ background worker so you can browse Are.na channels/blocks, connect remote posts into local boards with automatic local media mirroring, and optionally push local blocks back to Are.na.

## Deliverables

1. **Server-Side Official SDK Wrapper (`src/lib/arena-bridge.ts`)**
   - Install `@aredotna/sdk`, `bullmq`, and `ioredis`.
   - Inspect `node_modules/@aredotna/sdk` exports first so all client calls match the published OpenAPI-generated facade exactly.
   - Wrap `@aredotna/sdk` strictly on the server (add `import 'server-only'`) using `process.env.ARENA_ACCESS_TOKEN` (optional for public reads, required for private channels and write operations).
   - Add a Redis-backed token-bucket rate limiter respecting the 30 req/min guest floor and honoring `Retry-After` headers with exponential backoff.
   - Support parsing any user input into a remote target: full Are.na channel URL (`are.na/user/slug`), block URL (`are.na/block/12345`), channel slug, or bare numeric ID.
   - Gracefully handle HTTP 403 on `/v3/search` (Are.na gates search behind Premium) by falling back cleanly to direct URL/slug/ID lookup.

2. **BullMQ Background Sync & Mirroring Worker (`src/worker/index.ts`, `src/lib/queue.ts`)**
   - Connect to `process.env.REDIS_URL || 'redis://127.0.0.1:6379'`.
   - Implement three idempotent job processors:
     - `bridge-block`: Fetch remote block metadata via `@aredotna/sdk`, download its image or attachment from `images.are.na` into `/data/media` via `src/lib/storage.ts` (so local boards work offline with zero link rot), upsert into `blocks` (`origin = 'arena_bridged'`, `arena_block_id`, `arena_source_url`, `arena_snapshot_json`), and connect it to the chosen local channel(s).
     - `sync-channel`: Paginate through a watched Are.na channel's contents, mirror each block, upsert the local channel (`bridge_sync_mode = 'pull_mirror'` or `'bidirectional'`), preserve remote order, and update `last_synced_at`.
     - `push-to-arena`: Optional one-click push of a local block (URL, Markdown text, or local file via `@aredotna/sdk`'s presigned upload flow) to a target Are.na channel, polling async URL processing until ready and saving the returned `arena_block_id`.

3. **Bridge API Routes & UI (`src/app/api/bridge/*`, `src/app/bridge/page.tsx`)**
   - `GET /api/bridge/inspect?q=...` — Preview any remote Are.na URL, slug, or block ID live.
   - `POST /api/bridge/connect` — Enqueue `bridge-block` to connect a remote block to one or more local channels.
   - `POST /api/bridge/sync` — Link and sync a remote Are.na channel to a local board (plus job status polling endpoint).
   - `POST /api/bridge/push` — Enqueue `push-to-arena` for a local block (enabled only when `ARENA_ACCESS_TOKEN` is configured).
   - `/bridge` page: Paste box for any Are.na URL/slug/ID, live Are.na-style preview grid, one-click **Connect to Local Board** popover, **Mirror Entire Channel** button, and sync job status indicator.
   - Update `BlockCard.tsx` and `BlockLightbox.tsx` to show a restrained `↗ Are.na` provenance badge on `arena_bridged` blocks linking directly to `https://www.are.na/block/:id`, plus an "Also on Are.na" remote connections section in the Lightbox.

## Verification & Handoff

- Run `npx tsc --noEmit` and `npm run build`, showing exact output.
- Run a grep/check confirming `ARENA_ACCESS_TOKEN` and `@aredotna/sdk` are never imported in any `'use client'` file or client bundle.
- Update `HANDOFF.md` with verified SDK method names, BullMQ job names, and `/api/bridge/*` routes.
