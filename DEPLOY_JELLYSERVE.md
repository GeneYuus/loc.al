# Deploying loc.al on Windows Jellyserve

This guide deploys **loc.al** alongside your existing Jellyserve stack (`D:\Jellyserve\docker-compose.yml` on `media-server`, Tailscale `100.78.162.22` / `media-server.tail315fc7.ts.net`, Tugtainer on port `9412`) on port **`3080`** without restarting or disturbing Jellyfin, Miniflux, Mealie, Tracearr, Sonarr, Radarr, Prowlarr, Seerr, or RdtClient.

---

## Verified Home Server Port & Path Map

| Service | Host Port -> Container Port | Persistent Bind Mounts / Notes |
| :--- | :--- | :--- |
| **`arena-local` (NEW)** | **`0.0.0.0:3080->3080/tcp`** | `D:/Jellyserve/ArenaLocal/media:/data/media` (build context `D:/Jellyserve/ArenaLocal/src`, `1500M` limit, Tugtainer-protected) |
| **`arena-db` (NEW)** | Internal `5432/tcp` only | `D:/Jellyserve/ArenaLocal/postgres:/var/lib/postgresql/data` (`postgres:17-alpine`, DB `arena_local`, user `arena`, Tugtainer-protected) |
| **`arena-redis` (NEW)** | Internal `6379/tcp` only | `D:/Jellyserve/ArenaLocal/redis:/data` (`redis:7-alpine --appendonly yes`, Tugtainer-protected) |
| `tracearr` | `3210->3000/tcp` | Existing named volumes (`tracearr_*`) |
| `seerr` | `5055->5055/tcp` | Existing |
| `rdtclient` | `6500->6500/tcp` | `D:/Jellyserve/RdtClient:/config`, `D:/Jellymedia:/data` (Tugtainer-protected) |
| `radarr` | `7878->7878/tcp` | Existing |
| `miniflux` + `miniflux-db` | `8085->8080/tcp` (`5432` internal) | Existing (`postgres:17-alpine` convention) |
| `jellyfin` | `8096->8096/tcp` | `D:/Jellyserve/Jellyfin:/config`, `D:/Jellymedia:/data` (Tugtainer-protected) |
| `flaresolverr` | `8191->8191/tcp` | Existing |
| `sonarr` | `8989->8989/tcp` | Existing |
| `tugtainer` | `9412->80/tcp` | Container updater — requires forward-slash Windows mounts & `dev.quenary.tugtainer.protected: "true"` |
| `prowlarr` | `9696->9696/tcp` | Existing |
| `mealie` | `9925->9000/tcp` | `D:/Jellyserve/mealie:/app/data`, `TZ=America/New_York`, `BASE_URL=http://100.78.162.22:9925` |

> **Critical Tugtainer Rules:**
> 1. Every Windows bind mount in `D:\Jellyserve\docker-compose.yml` **must** use forward slashes (`D:/Jellyserve/ArenaLocal/...`), never backslashes (`D:\...`), so Tugtainer never throws `Cannot represent bind`.
> 2. Every loc.al service (`arena-db`, `arena-redis`, `arena-local`) **must** set `dev.quenary.tugtainer.protected: "true"` so Tugtainer never stops, removes, or tries to pull the local `loc.al:latest` image.

---

## Option A — Recommended Automated Installer (`docker/install-jellyserve.ps1`)

1. Copy this repository into `D:\Jellyserve\ArenaLocal\src` (so `D:\Jellyserve\ArenaLocal\src\docker\Dockerfile` and `D:\Jellyserve\ArenaLocal\src\docker\install-jellyserve.ps1` exist).
2. Add your secrets to `D:\Jellyserve\.env` (copy keys from `docker/.env.example`):
   - `ARENA_DB_PASSWORD` — strong random PostgreSQL 17 password
   - `LOCAL_NA_API_KEY` — shared secret for the Manifest V3 Web Clipper (`X-Local-Api-Key`)
   - `ARENA_ACCESS_TOKEN` — optional server-side Are.na API v3 personal access token
3. Open **PowerShell as Administrator** (or standard PowerShell if firewall rule is already configured) and run:

```powershell
powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\ArenaLocal\src\docker\install-jellyserve.ps1"
```

What the installer does automatically:
- Creates `D:\Jellyserve\ArenaLocal\{src,postgres,redis,media}` if missing.
- Backs up `D:\Jellyserve\docker-compose.yml` to `D:\Jellyserve\docker-compose.yml.arena_local.<yyyyMMdd_HHmmss>.bak`.
- Idempotently injects `arena-db`, `arena-redis`, and `arena-local` under `services:` using UTF-8 without BOM.
- Validates syntax via `docker compose -f "D:\Jellyserve\docker-compose.yml" config --quiet` (automatically restoring the backup if validation fails).
- Builds and launches **only** `arena-db`, `arena-redis`, and `arena-local` without touching Jellyfin, Miniflux, Mealie, or Tracearr.
- If elevated (`$isAdmin`), creates inbound Windows Firewall rule `"loc.al 3080"` (`TCP 3080`, `-Profile Any`); if non-elevated, prints a yellow reminder to run once as Administrator if `lukes-phone` (`100.115.99.89`) cannot reach `http://100.78.162.22:3080`.
- Verifies mounts and `dev.quenary.tugtainer.protected` labels via PowerShell-safe JSON inspection (`(docker inspect arena-local | ConvertFrom-Json)[0]`).

---

## Option B — Manual Compose Setup

If you prefer editing `D:\Jellyserve\docker-compose.yml` directly:

1. Create directories and back up Compose:
   ```powershell
   foreach ($sub in @("src", "postgres", "redis", "media")) {
     New-Item -ItemType Directory -Force -Path "D:\Jellyserve\ArenaLocal\$sub" | Out-Null
   }
   $ts = Get-Date -Format "yyyyMMdd_HHmmss"
   Copy-Item "D:\Jellyserve\docker-compose.yml" "D:\Jellyserve\docker-compose.yml.arena_local.$ts.bak"
   ```
2. Paste the three services from `docker/docker-compose.snippet.yml` under `services:` in `D:\Jellyserve\docker-compose.yml`.
3. Validate syntax and launch only loc.al:
   ```powershell
   docker compose -f "D:\Jellyserve\docker-compose.yml" config --quiet
   docker compose -f "D:\Jellyserve\docker-compose.yml" up -d --build arena-db arena-redis arena-local
   ```
4. Add the Windows Firewall rule (Administrator PowerShell):
   ```powershell
   New-NetFirewallRule `
     -DisplayName "loc.al 3080" `
     -Direction Inbound `
     -Action Allow `
     -Protocol TCP `
     -LocalPort 3080 `
     -Profile Any
   ```

---

## Verification & Smoke Tests

1. **Inspect mounts & Tugtainer protection (PowerShell-safe JSON — avoids Go-template quote stripping):**
   ```powershell
   $c = (docker inspect arena-local | ConvertFrom-Json)[0]
   $c.Config.Labels.'dev.quenary.tugtainer.protected'
   $c.Mounts | Select-Object Source, Destination
   ```
2. **Local health check (expect HTTP `200` with `{"status":"ok","db":"connected",...}`):**
   ```powershell
   Invoke-RestMethod -Uri "http://127.0.0.1:3080/api/health"
   ```
3. **Tailscale & MagicDNS checks:**
   - Tailscale IP: `http://100.78.162.22:3080`
   - MagicDNS: `http://media-server.tail315fc7.ts.net:3080`
   - Tugtainer UI: `http://127.0.0.1:9412` (confirm zero bind-mount errors and all three containers show protected)
4. **Load the Manifest V3 Web Clipper:**
   - **Chrome / Edge:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `D:\Jellyserve\ArenaLocal\src\extension`.
   - **Waterfox / Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `D:\Jellyserve\ArenaLocal\src\extension\manifest.json`.
   - Set Server URL to `http://100.78.162.22:3080`, paste `LOCAL_NA_API_KEY`, and save.

---

## Troubleshooting

### Windows NAT: `port is already allocated` on `3080`
If Docker Desktop on Windows throws `Bind for 0.0.0.0:3080 failed: port is already allocated` even when nothing is listening on `3080`, Windows Hyper-V / WinNAT has temporarily reserved the port range. Run the following in an **Administrator PowerShell**, then re-run `up -d`:

```powershell
net stop winnat
net start winnat
docker compose -f "D:\Jellyserve\docker-compose.yml" up -d arena-db arena-redis arena-local
```

### Updating loc.al Later
Copy updated repository files into `D:\Jellyserve\ArenaLocal\src`, then rebuild only `arena-local`:

```powershell
docker compose -f "D:\Jellyserve\docker-compose.yml" up -d --build --no-deps arena-local
```
