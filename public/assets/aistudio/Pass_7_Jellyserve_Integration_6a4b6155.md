# Pass 7 — Jellyserve Docker Compose Integration, Port/Path Mapping, Tugtainer Protection & Windows Bootstrap

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 6 is in the project.

## Objective

Read `HANDOFF.md` first, then finalize **Local.na**'s Docker Compose integration, host path/port mapping, Tugtainer protection labels, and safe Windows PowerShell installer based on the **Home Server** notebook (`D:\Jellyserve\docker-compose.yml` on `media-server`, Tailscale `100.78.162.22` / `media-server.tail315fc7.ts.net`, Tugtainer on port `9412`).

## Home Server Port & Path Map (Verified Dec 11, 2026)

| Service | Host Port -> Container Port | Host Bind Mounts / Notes |
| :--- | :--- | :--- |
| **`arena-local` (NEW)** | **`0.0.0.0:3080->3080/tcp`** | `D:/Jellyserve/ArenaLocal/media:/data/media` (build context `D:/Jellyserve/ArenaLocal/src`) |
| **`arena-db` (NEW)** | Internal `5432/tcp` only | `D:/Jellyserve/ArenaLocal/postgres:/var/lib/postgresql/data` (`postgres:17-alpine`) |
| **`arena-redis` (NEW)** | Internal `6379/tcp` only | `D:/Jellyserve/ArenaLocal/redis:/data` (`redis:7-alpine`) |
| `tracearr` | `3210->3000/tcp` | Permanent named volumes (`tracearr_*`) |
| `seerr` | `5055->5055/tcp` | Existing |
| `rdtclient` | `6500->6500/tcp` | `D:/Jellyserve/RdtClient:/config`, `D:/Jellymedia:/data` (Tugtainer-protected) |
| `radarr` | `7878->7878/tcp` | Existing |
| `miniflux` + `miniflux-db` + `miniflux-icons` | `8085->8080/tcp` (`5432` internal) | Existing (`postgres:17-alpine` DB convention) |
| `jellyfin` | `8096->8096/tcp` | `D:/Jellyserve/Jellyfin:/config`, `D:/Jellymedia:/data` (Tugtainer-protected) |
| `flaresolverr` | `8191->8191/tcp` | Existing |
| `sonarr` | `8989->8989/tcp` | Existing |
| `tugtainer` | `9412->80/tcp` | Container updater — requires forward-slash Windows bind mounts & `dev.quenary.tugtainer.protected: "true"` |
| `prowlarr` | `9696->9696/tcp` | Existing |
| `mealie` | `9925->9000/tcp` | `D:/Jellyserve/mealie:/app/data`, `TZ=America/New_York`, `BASE_URL=http://100.78.162.22:9925` |

## Deliverables

1. **Harden `docker/Dockerfile` & `docker/entrypoint.sh`**
   - Verify multi-stage `node:22-alpine` build (`deps` -> `builder` -> `runner`), `sharp` native deps, non-root `nextjs` user with write ownership on `/data/media`, automatic Drizzle migrations on boot, clean `SIGTERM`/`SIGINT` shutdown of both Next.js standalone (`PORT=3080`, `HOSTNAME=0.0.0.0`) and the BullMQ worker, and `HEALTHCHECK` on `http://127.0.0.1:3080/api/health`.

2. **Update `docker/docker-compose.snippet.yml` for `D:\Jellyserve\docker-compose.yml`**
   - Use **forward slashes** on all `D:/Jellyserve/ArenaLocal/...` bind mounts (prevents Tugtainer `Cannot represent bind` errors) and attach **`dev.quenary.tugtainer.protected: "true"`** to all three services so Tugtainer never stops, removes, or attempts to pull the local `local-na:latest` build:

```yaml
  arena-db:
    image: postgres:17-alpine
    container_name: arena-db
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    environment:
      POSTGRES_USER: arena
      POSTGRES_PASSWORD: ${ARENA_DB_PASSWORD:-change_me_strong_password}
      POSTGRES_DB: arena_local
      TZ: America/New_York
    volumes:
      - D:/Jellyserve/ArenaLocal/postgres:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U arena -d arena_local"]
      interval: 10s
      timeout: 5s
      retries: 5

  arena-redis:
    image: redis:7-alpine
    container_name: arena-redis
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - D:/Jellyserve/ArenaLocal/redis:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  arena-local:
    build:
      context: D:/Jellyserve/ArenaLocal/src
      dockerfile: docker/Dockerfile
    image: local-na:latest
    container_name: arena-local
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    depends_on:
      arena-db:
        condition: service_healthy
      arena-redis:
        condition: service_healthy
    ports:
      - "0.0.0.0:3080:3080"
    deploy:
      resources:
        limits:
          memory: 1500M
    environment:
      NODE_ENV: production
      PORT: "3080"
      HOSTNAME: "0.0.0.0"
      TZ: America/New_York
      BASE_URL: "http://100.78.162.22:3080"
      DATABASE_URL: "postgresql://arena:${ARENA_DB_PASSWORD:-change_me_strong_password}@arena-db:5432/arena_local"
      REDIS_URL: "redis://arena-redis:6379"
      MEDIA_ROOT: "/data/media"
      ARENA_ACCESS_TOKEN: "${ARENA_ACCESS_TOKEN:-}"
      LOCAL_API_KEY: "${LOCAL_NA_API_KEY:-change_me_clipper_key}"
    volumes:
      - D:/Jellyserve/ArenaLocal/media:/data/media
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3080/api/health || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
```

3. **Idempotent Windows PowerShell Installer (`docker/install-jellyserve.ps1`), `docker/.env.example`, and `DEPLOY_JELLYSERVE.md`**
   - Implement `docker/install-jellyserve.ps1` following the exact Jellyserve host safety conventions:
     1. Create `D:\Jellyserve\ArenaLocal\{src,postgres,redis,media}` if missing.
     2. Back up `D:\Jellyserve\docker-compose.yml` to `D:\Jellyserve\docker-compose.yml.arena_local.<yyyyMMdd_HHmmss>.bak`.
     3. Inject `arena-db`, `arena-redis`, and `arena-local` only if not already present, writing UTF-8 without BOM (`[System.Text.UTF8Encoding]::new($false)`).
     4. Validate with `docker compose -f "D:\Jellyserve\docker-compose.yml" config --quiet` (automatically restoring the backup if validation fails).
     5. Build and start only the Local.na services (`docker compose -f "D:\Jellyserve\docker-compose.yml" up -d --build arena-db arena-redis arena-local`) so Jellyfin, Miniflux, Mealie, and Tracearr stay untouched.
     6. Check `$isAdmin` before adding Windows Firewall rule `"Local.na 3080"` (inbound TCP `3080`, Profile Any); if non-elevated, print a yellow tip to run once as Administrator if `lukes-phone` (`100.115.99.89`) cannot reach `http://100.78.162.22:3080`.
     7. Verify mounts and `dev.quenary.tugtainer.protected` via PowerShell-safe `(docker inspect arena-local | ConvertFrom-Json)[0]` (avoiding Go-template double quotes that PowerShell strips).
   - Document in `DEPLOY_JELLYSERVE.md` that if Windows NAT ever throws `port is already allocated` on `3080`, run `net stop winnat; net start winnat` in an Administrator PowerShell and re-run `up -d`.

## Verification & Handoff

- Audit `src/` to confirm zero hardcoded `localhost` or `127.0.0.1` URLs in client components (relative `/api/...` only).
- Validate Dockerfile syntax, PowerShell script syntax, and `npm run build`, showing exact command outputs.
- Finalize `HANDOFF.md` with smoke-test URLs (`http://127.0.0.1:3080/api/health`, `http://100.78.162.22:3080`, and `http://media-server.tail315fc7.ts.net:3080`).
