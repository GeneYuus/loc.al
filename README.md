# loc.al  

https://www.are.na/luke-sincavage

[![Publish loc.al Container Image](https://github.com/GeneYuus/loc.al/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/GeneYuus/loc.al/actions/workflows/docker-publish.yml)
[![Container Registry](https://img.shields.io/badge/GHCR-ghcr.io%2Fgeneyuus%2Floc.al-111111?logo=docker&logoColor=white)](https://github.com/GeneYuus/loc.al/pkgs/container/loc.al)
[![License: MIT](https://img.shields.io/badge/License-MIT-111111.svg)](LICENSE)

**loc.al** is a self-hosted [Are.na](https://www.are.na) alternative and bidirectional Are.na API v3 bridge built on Next.js 15, PostgreSQL 17, Redis 7, and content-addressed local media storage.

Keep every image, PDF, link, note, and channel permanently on your own disk -- with optional two-way sync to your Are.na account, an archive-first auto-pruner for free-tier block limits, and a calm, native Are.na reading and collecting interface.

---

## Highlights

- **Permanent Local Media Vault** -- Content-addressed SHA-256 storage (`/data/media`), automatic Sharp WebP thumbnails, 24px frosted blur-up placeholders (`blur_data_url`), animated GIF/WebP preservation, and zero-CLS progressive image loading.
- **Bidirectional Are.na API v3 Bridge** -- Sign in with a Read & Write Personal Access Token (zero-config) or optional self-hosted Are.na OAuth 2.0 (PKCE). Mirror channels locally, push new blocks back to Are.na, browse remote profiles/groups/channels, and export any channel as JSON, HTML, or ZIP.
- **Archive-First Auto-Pruner** -- Automatically frees Are.na online block slots when approaching your cap, gated by live disk SHA-256 verification and per-block/per-channel prune shields. Pruned blocks remain forever in your local vault with one-click restore back to Are.na.
- **Fast Caching & Background Sync** -- Redis 7 L2 stale-while-revalidate HTTP cache with ETag conditional requests, single-flight request coalescing, BullMQ background worker, and dual-bucket rate limiting.
- **Native Are.na Typography & Themes** -- Built on `@aredotna/tokens`, `@aredotna/icons`, and the variable Areal typeface with four themes (`Light`, `Dark`, `Dawn`, `Dusk`, plus time-of-day Twilight), three grid densities (`Compact`, `Comfortable`, `Spacious`), Grid/Table/Presentation views, and keyboard navigation.
- **Manifest V3 Web Clipper** -- Save links, images, and highlighted text directly from Chrome, Edge, Firefox, or Waterfox into any local channel (`extension/`).
- **Zero-Database Preview Mode** -- Automatically falls back to a local `.loc-al-demo/` file store when `DATABASE_URL` and `PGHOST` are unset, making local evaluation and development effortless.

---

## Quick Start (Any Docker Server)

Deploy the prebuilt multi-stage GHCR image (`ghcr.io/geneyuus/loc.al:latest`) alongside PostgreSQL 17 and Redis 7 in under two minutes -- zero local compilation required.

### 1. Download Compose & Environment Template

```bash
mkdir -p loc-al && cd loc-al
curl -fsSLO https://raw.githubusercontent.com/GeneYuus/loc.al/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/GeneYuus/loc.al/main/.env.example -o .env
```

### 2. Generate Required Secrets in `.env`

Generate strong random values for PostgreSQL, per-user Are.na token encryption (AES-256-GCM), and the Web Clipper API key:

```bash
# macOS / Linux (requires openssl)
echo "LOC_AL_DB_PASSWORD=$(openssl rand -hex 24)"
echo "SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "LOCAL_API_KEY=$(openssl rand -hex 24)"
```

Update `LOC_AL_DB_PASSWORD`, `SESSION_ENCRYPTION_KEY`, `LOCAL_API_KEY`, `BASE_URL`, `APP_URL`, and `TZ` in `.env`.

### 3. Start the Stack

```bash
docker compose up -d
```

Check health (expect HTTP `200` with `"status":"ok"`):

```bash
curl -fsS http://localhost:3080/api/health
```

Open **`http://localhost:3080`** in your browser and sign in at `/login` with an Are.na Read & Write Personal Access Token (or create a local-only account).

---

## Documentation Guides

| Guide | Purpose |
| :--- | :--- |
| **[Generic Docker Setup Guide](docs/DOCKER_SETUP.md)** | Complete step-by-step setup for any Linux, macOS, Windows, Synology, Unraid, TrueNAS, or Proxmox Docker host -- including volume permissions (`uid 1001`), reverse proxies (Caddy, Nginx, Traefik, Tailscale Serve), updates, and backups. |
| **[LLM Home-Server Mapper](docs/LLM_SERVER_MAPPER.md)** | Copy-paste this structured prompt into Claude, ChatGPT, Gemini, or a coding agent to inspect your existing home server stack, resolve port/path/UID conflicts, and generate an exact ready-to-run configuration. |
| **[Self-Hosted Are.na Auth Guide](docs/ARENA_SELF_HOSTED_AUTH.md)** | Configure zero-config Read & Write Personal Access Tokens or optional Are.na OAuth 2.0 application credentials behind a reverse proxy or Tailscale. |
| **[Windows Jellyserve Deployment](DEPLOY_JELLYSERVE.md)** | Dedicated Windows Docker Desktop + Tugtainer installer and updater guide (`docker/install-jellyserve.ps1` & `docker/update-jellyserve.ps1`). |

---

## Architecture

```text
Browser / Web Clipper (Manifest V3)
        |
        v  HTTP :3080 (or Reverse Proxy / Tailscale HTTPS)
+---------------------------------------------------------------+
|  loc-al  (node:22-bookworm-slim, non-root uid 1001)           |
|  - Next.js 15 App Router standalone server (:3080)            |
|  - BullMQ background sync & mirror worker (arena-bridge)      |
|  - Idempotent startup migrations (migrate.cjs)                |
|  - Content-addressed SHA-256 media store (/data/media)        |
+------------------+------------------------+-------------------+
                   |                        |
                   v                        v
     +-------------------------+  +-------------------------+
     | loc-al-db               |  | loc-al-redis            |
     | PostgreSQL 17 Alpine    |  | Redis 7 Alpine (AOF)    |
     | Users, channels, blocks |  | BullMQ queues, rate     |
     | connections, sync log   |  | limits, L2 SWR cache    |
     +-------------------------+  +-------------------------+
```

---

## Browser Web Clipper

The Manifest V3 extension lives in [`extension/`](extension/) and works in both Chromium and Firefox-based browsers:

- **Chrome / Edge / Brave / Arc**: Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and choose the `extension/` folder.
- **Firefox / Waterfox / Zen**: Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and choose `extension/manifest.json`.
- Click **Server Settings** in the popup, set your **loc.al Server URL** (for example `http://localhost:3080` or `https://local.example.com`), and paste `LOCAL_API_KEY` from your `.env` file.

---

## Updating

When a new release is published to GHCR (`ghcr.io/geneyuus/loc.al:latest`), update with zero local build and zero disruption to PostgreSQL or Redis:

```bash
docker compose pull loc-al
docker compose up -d --no-build --force-recreate --no-deps loc-al
```

Idempotent PostgreSQL schema migrations run automatically before the Next.js server starts.

---

## Local Development (Without Docker)

```bash
npm install
npm run dev
```

When `DATABASE_URL` and `PGHOST` are not set, `loc.al` boots automatically in interactive Demo Mode backed by `.loc-al-demo/`.

Run verification checks:

```bash
./node_modules/.bin/tsc --noEmit
bun test --conditions=react-server src/lib/*.test.ts
npm run lint
npm run build
```

---

## Security Notes

- Keep `SESSION_ENCRYPTION_KEY` (32-byte hex), `LOC_AL_DB_PASSWORD`, and `LOCAL_API_KEY` strictly private in `.env` (never commit `.env`).
- Are.na credentials are encrypted at rest with AES-256-GCM and never exposed to client bundles.
- All outbound URL scraping and remote image mirroring enforce strict SSRF protections (private/loopback/link-local IP blocking and redirect validation).
- Set `TRUST_PROXY_HEADERS="true"` only when running behind a trusted reverse proxy (Caddy, Nginx, Traefik, or Tailscale Serve) that sets `X-Forwarded-Proto` and `X-Forwarded-Host`.

---

## License

MIT -- see [LICENSE](LICENSE).
