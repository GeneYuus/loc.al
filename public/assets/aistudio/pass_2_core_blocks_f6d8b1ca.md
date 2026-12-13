# Pass 2 — Local Channels, Six Block Types, SSRF-Safe Scraper & Lightbox

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 1 is in the project before running this prompt.

## Objective

Read `HANDOFF.md` first, then build the complete local-first Are.na core experience: SSRF-safe link ingestion, all 6 block types, bidirectional connections, split Lightbox with backlinks and comments, and a keyboard-navigable Connect popover.

## Deliverables

1. **SSRF-Safe URL Scraper (`src/lib/scraper.ts`)**
   - Resolve target hostnames via DNS and explicitly reject any IP in loopback (`127.0.0.0/8`, `::1`), RFC1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`), and IPv6 ULA (`fc00::/7`) — including across HTTP redirects.
   - Extract OpenGraph metadata (`title`, `description`, `image`), readable article excerpt (modeled on Are.na's `metascraper-readerable` / `metascraper-fulltext` approach), and detect YouTube, Vimeo, and SoundCloud oEmbeds (`Media` blocks).
   - Sanitize any `embed_html` and download preview thumbnails through `src/lib/storage.ts` into `/data/media`.

2. **Core REST Route Handlers (`src/app/api/*`)**
   - `GET/POST /api/channels` and `GET/PATCH/DELETE /api/channels/[slug]` (visibility: `open` | `closed` | `private`, title, Markdown description).
   - `GET/POST /api/blocks` and `GET/PATCH/DELETE /api/blocks/[id]` supporting:
     - Multipart drag-and-drop file upload (`Image` or `Attachment`)
     - Raw Markdown note (`Text`)
     - URL ingestion via `scraper.ts` (`Link` or `Media`)
     - Nested channel reference (`Channel`)
   - `POST/PATCH/DELETE /api/connections` supporting multi-channel connect, disconnect (without deleting the block), `is_pinned` toggle, and fractional-index `position` reorder.
   - `GET/POST/DELETE /api/comments` on blocks.
   - `GET /api/media/[...key]` streaming files from `MEDIA_ROOT` with `ETag`, `Cache-Control`, `Range` support, and path-traversal protection.

3. **Are.na UI Components (Strictly Using `@aredotna/tokens` & `@aredotna/icons`)**
   - `TopBar.tsx`: Global search input, `+ New Channel` trigger, `/bridge` link, light/dark theme toggle.
   - `ChannelHeader.tsx`: Channel title styled in its semantic visibility color (`open` / `closed` / `private`), Markdown description, block count, and Grid/Table/Present view switcher shell.
   - `BlockCard.tsx`: Strict `1:1` square tile with 1px hairline border rendering all 6 types (`Image`, `Text`, `Link`, `Attachment`, `Media`, nested `Channel`) plus a clean hover overlay (`Connect →` and external source link).
   - `BlockLightbox.tsx`: Split modal showing full-res asset/Markdown/oEmbed on the left and editable title, description, alt-text, **All Connections** backlinks list, and **Comments** on the right.
   - `ConnectPopover.tsx`: Instant channel search + multi-select connection popover with keyboard arrow/Enter navigation (inspired by Are.na's `use-keyboard-list-navigation`).
   - App pages: `/` (Chronological Feed / Channels overview), `/[username]/[slug]` (Channel grid with drag-and-drop upload & drag-reorder), and `/block/[id]`.

## Verification & Handoff

- Write and run unit tests for `src/lib/scraper.ts` proving `127.0.0.1`, `169.254.169.254`, `10.0.0.1`, `192.168.1.1`, and `::1` are rejected.
- Verify zero hardcoded hex colors in JSX/TSX components (all colors via `@aredotna/tokens`) and zero hardcoded `localhost` URLs in client fetches (relative `/api/...` only).
- Run `npx tsc --noEmit` and `npm run build`, show exact output, and update `HANDOFF.md`.
