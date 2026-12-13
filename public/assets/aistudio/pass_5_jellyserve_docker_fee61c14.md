# Pass 5 — Jellyserve Docker Packaging & Windows Deployment

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 4 is in the project.

## Objective

Read `HANDOFF.md` first, then package **Local.na** for production deployment inside the existing Windows **Jellyserve** stack (`D:\Jellyserve\docker-compose.yml` on `jellyserve_default`, port `3080`, Tailscale `100.78.162.22:3080`, Tugtainer on port `9412`).

## Deliverables

1. **Multi-Stage Production Dockerfile (`docker/Dockerfile`)**
   - Base on `node:22-alpine` with `sharp` native compatibility and clean layer caching (`deps` -> `builder` -> `runner`).
   - Run as a non-root `nextjs` user with write ownership on `/data/media`.
   - Include a lightweight startup entrypoint (`docker/entrypoint.sh`) that runs Drizzle PostgreSQL migrations automatically on boot, then launches the Next.js standalone server (`PORT=3080`, `HOSTNAME=0.0.0.0`) alongside the BullMQ worker (`src/worker/index.ts`) cleanly with signal handling (`SIGTERM`/`SIGINT`).
   - Add `HEALTHCHECK` polling `http://127.0.0.1:3080/api/health`.

2. **Jellyserve Docker Compose Snippet (`docker/docker-compose.snippet.yml`)**
   - Define three services matching the host's conventions:
     - `arena-db`: `postgres:17-alpine`, volume `D:/Jellyserve/ArenaLocal/postgres:/var/lib/postgresql/data`, `pg_isready` healthcheck, no published host port.
     - `arena-redis`: `redis:7-alpine` (`--appendonly yes`), volume `D:/Jellyserve/ArenaLocal/redis:/data`, `redis-cli ping` healthcheck, no published host port.
     - `arena-local`: builds from `D:/Jellyserve/ArenaLocal/src` (`docker/Dockerfile`), publishes `0.0.0.0:3080:3080`, mounts `D:/Jellyserve/ArenaLocal/media:/data/media`, waits on healthy `arena-db` and `arena-redis`.
   - **Critical Windows/Tugtainer Rule:** Every Windows bind mount MUST use forward slashes (`D:/Jellyserve/ArenaLocal/...`) so Tugtainer never throws `Cannot represent bind`.

3. **Environment Template & Deployment README (`docker/.env.example`, `DEPLOY_JELLYSERVE.md`)**
   - Document required variables (`ARENA_DB_PASSWORD`, `ARENA_ACCESS_TOKEN`, `LOCAL_NA_API_KEY`).
   - Include the exact Administrator PowerShell commands to create `D:\Jellyserve\ArenaLocal\{src,postgres,redis,media}`, back up `D:\Jellyserve\docker-compose.yml`, open Windows Firewall inbound TCP port `3080`, and run `docker compose -f "D:\Jellyserve\docker-compose.yml" up -d --build arena-db arena-redis arena-local` without disturbing Jellyfin, Miniflux, or Dispatcharr.

## Verification & Handoff

- Audit the entire `src/` directory to confirm zero hardcoded `localhost` or `127.0.0.1` URLs in client components (relative `/api/...` only).
- Validate Dockerfile syntax and `npm run build`, showing exact command outputs.
- Finalize `HANDOFF.md` with deployment checklist and smoke-test URLs (`http://127.0.0.1:3080/api/health` and `http://100.78.162.22:3080`).
