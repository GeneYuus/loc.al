# Pass 12 — Complete Are.na Mirror UX, Visual/Wrapping Audit & Final Jellyserve Rollout

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 11 is in the project.

## Objective

Read `HANDOFF.md` first, then finish mirroring Are.na's full site experience locally (Live Feed, Notifications, Groups, Following), run a **comprehensive visual, line-wrapping, and responsive scalability audit** (specifically fixing Are.na Bridge profile bio wrapping and preview/mobile scaling), and finalize Jellyserve Docker environment variables and end-to-end verification.

## Deliverables

1. **Unified Local + Live Are.na Feed (`/`)**
   - For signed-in users with connected `arena_credentials`: merge local channel activity with live cursor-paginated `GET /v3/me/feed` (`next_cursor` / `prev_cursor` "Load more" pagination) with a clean `All` / `Local` / `Are.na` filter bar.
   - Every remote Are.na feed block includes a one-click **Connect →** button that mirrors it into a local board immediately.
   - For unauthenticated guests: render public/open local channel activity + a clean Explore strip of public channels (zero login wall).

2. **Notifications Center (`/notifications` & `TopBar.tsx` Bell)**
   - Combine live `GET /v3/me/notifications` (`unread=true` badge count) with local system events (sync completed, auto-prune freed N online slots, token scope warnings).
   - Wire individual `POST /v3/me/notifications/{id}/read` and **"Mark all as read"** (`POST /v3/me/notifications/read`).

3. **Groups & Following Views (`/groups`, `/groups/[slug]`, `/[username]/following`)**
   - Mirror Are.na's Groups UI using `@aredotna/tokens` and `@aredotna/icons`:
     - List user groups (`GET /v3/users/{id}/groups`), group contents (`GET /v3/groups/{id}/contents` with type filter), member roster (`GET /v3/groups/{id}/members`), and shareable invite code controls (`GET/POST/DELETE /v3/groups/{id}/invite`).
   - Add `/[username]/following` tab filtering followed `Users`, `Channels`, and `Groups` (`GET /v3/users/{id}/following`), with one-click **"Mirror Channel Locally"** on any followed Are.na channel.

4. **Visual, Line-Wrapping & Responsive Scalability Audit (AI Studio Preview + Desktop + Mobile)**
   - **Fix Profile Bio & Long-Text Wrapping (especially in `/bridge` and `/[username]`):**
     - Audit every flex and grid container holding profile bios, Markdown descriptions, channel titles, and raw URLs to ensure `min-w-0` is applied on flex/grid children (preventing flex blowout).
     - Enforce `overflow-wrap: anywhere`, `word-break: break-word`, and `whitespace-pre-wrap` on profile bios, block descriptions, comments, and source URLs so long links, unbroken strings, or multi-paragraph Are.na bios wrap cleanly inside their container with zero clipping or horizontal bleed.
   - **Responsive Scalability Across Preview & Web Viewports (`360px` mobile, `640px–960px` AI Studio preview pane, `1280px+` desktop):**
     - Prevent root horizontal scroll (`overflow-x: clip` on `body`/main shells) while keeping wide tables (`ChannelTableView`, `prune_audit_log`) cleanly wrapped in `overflow-x-auto`.
     - Use fluid responsive block grids (`grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr))`) so 1:1 `BlockCard` tiles scale cleanly in narrow AI Studio preview panes and on mobile (`lukes-phone`) without squishing or overflowing.
     - Collapse `TopBar.tsx` cleanly at narrow widths (wrap/compact controls without overlapping the search input), stack `BlockLightbox.tsx` vertically (media top, metadata/connections/comments bottom) below `768px`, and verify `@aredotna/tokens` contrast in both Light and Dark themes.

5. **Finalize Jellyserve Docker Config (`docker/.env.example`, `docker/docker-compose.snippet.yml`, `docker/install-jellyserve.ps1`)**
   - Add the new Pass 8–12 environment variables to `docker/.env.example` and `arena-local` in `docker/docker-compose.snippet.yml`:
     - `SESSION_ENCRYPTION_KEY` (32-byte hex key for encrypting per-user Are.na tokens in `arena_credentials`, auto-generated in `install-jellyserve.ps1` if missing)
     - `ARENA_OAUTH_CLIENT_ID` & `ARENA_OAUTH_CLIENT_SECRET` (optional, for OAuth2 PKCE)
     - `ARENA_USER_AGENT="Local.na/1.0 (+http://100.78.162.22:3080)"`
   - Preserve all Jellyserve host invariants: port `0.0.0.0:3080:3080`, forward-slash mounts (`D:/Jellyserve/ArenaLocal/...`), and `dev.quenary.tugtainer.protected: "true"` on `arena-db`, `arena-redis`, and `arena-local`.

## Final Verification & Handoff

- Run full verification suite and report exact command outputs:
  1. `npx tsc --noEmit` and `npm run build`
  2. Unit tests (SSRF scraper, v3 rate limiter/ETag cache, archive-first sync, auto-pruner SHA-256 safety gate)
  3. Visual/layout audit checklist confirming profile bios in `/bridge` and `/[username]` wrap cleanly with zero horizontal overflow at `375px`, `768px`, and `1440px`, plus zero leaked secrets (`ARENA_ACCESS_TOKEN`, `SESSION_ENCRYPTION_KEY`, `access_token_enc`) in client bundles.
- Finalize `HANDOFF.md` with the complete end-to-end smoke-test checklist: guest browsing → optional `/setup` signup → PAT/OAuth2 connect → bidirectional sync → auto-prune dry-run → Jellyserve deploy on `http://100.78.162.22:3080`.
