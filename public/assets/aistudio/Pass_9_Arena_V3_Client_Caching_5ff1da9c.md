# Pass 9 — Full Are.na API v3.0.0 Client, Dual-Bucket Rate Limiter & ETag Cache

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 8 is in the project.

## Objective

Read `HANDOFF.md` first, then upgrade `src/lib/arena-bridge.ts` to full **Are.na API v3.0.0** compliance (`https://api.are.na`), including per-user token resolution, a header-driven dual-bucket Redis rate limiter, `ETag` / `If-None-Match` HTTP caching, and complete typed methods for Feeds, Notifications, Users, Channels, Blocks, Presigned S3 Uploads, Connections, and Groups.

## Deliverables

1. **Per-User Token Resolution & Mandatory Identification (`src/lib/arena-bridge.ts`)**
   - Keep `import 'server-only'`.
   - Resolve credentials per request: (1) signed-in user's decrypted token from `arena_credentials`, (2) optional server fallback `process.env.ARENA_ACCESS_TOKEN` for single-owner background jobs, or (3) unauthenticated guest mode for public reads.
   - Always send an explicit `User-Agent` header per Are.na's API guidelines: `process.env.ARENA_USER_AGENT || 'Local.na/1.0 (+http://100.78.162.22:3080)'`.

2. **Header-Driven Dual-Bucket Rate Limiter (`src/lib/arena-ratelimit.ts`)**
   - Are.na v3 enforces separate global read and write budgets (`read-minute`, `write-minute`, `write-hour`):
     - Guest: `30` reads/min
     - Free: `120` reads/min, `30` writes/min, `300` writes/hour
     - Premium: `300` reads/min, `60` writes/min, `1,500` writes/hour
     - Supporter: `600` reads/min, `120` writes/min, `3,000` writes/hour
   - Parse every response's `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Tier`, `X-RateLimit-Reset`, and `X-RateLimit-Bucket` headers into Redis keyed by `arena_user_id` (or `guest`).
   - Enforce a 250–500ms pacing delay between sequential write mutations, pause gracefully until `X-RateLimit-Reset` on `429 Too Many Requests`, and expose live budget telemetry for `/settings/sync`.

3. **HTTP `ETag` / `If-None-Match` Cache (`arena_http_cache` table + middleware)**
   - Store `{ cache_key, etag, status_code, body_json, expires_at }` in PostgreSQL (or Redis).
   - For unauthenticated public responses, honor `Cache-Control: max-age=300, public` locally without hitting Are.na.
   - For authenticated GET endpoints (`/v3/channels/{id}`, `/v3/blocks/{id}`, `/v3/users/{id}`), send `If-None-Match: <etag>` and serve the cached body on `304 Not Modified`.
   - Follow Are.na's "Paginate, Don't Enumerate" rule: default `per=24` for interactive UI and load additional pages on demand using `meta.has_more_pages` / `meta.next_page`.

4. **Complete Typed v3.0.0 Surface (Wrapping `@aredotna/sdk` + Typed Fallback Fetch)**
   - **System & User:** `GET /v3/ping`, `GET /v3/me`, `GET /v3/users/{id}`, `GET /v3/users/{id}/contents`, `GET /v3/users/{id}/followers`, `GET /v3/users/{id}/following`, `GET /v3/users/{id}/groups`.
   - **Feed & Notifications:** `GET /v3/me/feed` (cursor `next`/`prev`), `GET /v3/me/notifications` (`unread=true`), `POST /v3/me/notifications/read`, `POST /v3/me/notifications/{id}/read`.
   - **Channels & Contents:** `GET /v3/channels/{id}`, `GET /v3/channels/{id}/contents` (`sort=position_asc|position_desc|created_at_asc|created_at_desc|updated_at_asc|updated_at_desc`), `GET /v3/channels/{id}/connections`, `GET /v3/channels/{id}/followers`, `POST /v3/channels`, `PUT /v3/channels/{id}`, `DELETE /v3/channels/{id}`.
   - **Blocks & 3-Step Presigned Uploads:** `GET /v3/blocks/{id}`, `GET /v3/blocks/{id}/connections` (`filter=ALL|OWN|EXCLUDE_OWN`), `GET /v3/blocks/{id}/comments`, `POST /v3/blocks` (using preferred `channels` array + `silent: true` option), `PUT /v3/blocks/{id}`, `POST /v3/blocks/{id}/comments`, `DELETE /v3/comments/{id}`, plus `uploadFileToArena()` implementing `POST /v3/uploads/presign` → `PUT <upload_url>` with exact `Content-Type` → `POST /v3/blocks` with `value: "https://s3.amazonaws.com/arena_images-temp/<key>"`.
   - **Connections:** `GET /v3/connections/{id}`, `POST /v3/connections` (`silent: true`), `POST /v3/connections/{id}/move`, `PUT /v3/connections/{id}`, `DELETE /v3/connections/{id}`.
   - **Groups & Search:** `GET /v3/groups/{id}`, `GET /v3/groups/{id}/contents`, `GET /v3/groups/{id}/members`, `GET /v3/groups/{id}/invite`, `POST/DELETE /v3/groups/{id}/invite`, and `GET /v3/search` (handling `403` cleanly for non-Premium accounts).

## Verification & Handoff

- Add unit tests verifying `X-RateLimit-*` header parsing, `429` wait-until-reset backoff, `If-None-Match` / `304` cache hits, and `User-Agent` header injection.
- Run `npx tsc --noEmit` and `npm run build`, show exact outputs, and update `HANDOFF.md` for Pass 10.
