# Deploying & Updating loc.al on Windows Jellyserve

This guide deploys **loc.al** alongside your existing Jellyserve stack (`D:\Jellyserve\docker-compose.yml` on `media-server`, Tailscale `100.78.162.22` / `media-server.tail315fc7.ts.net`, Tugtainer on port `9412`) on port **`3080`** without restarting or disturbing Jellyfin, Miniflux, Mealie, Tracearr, Sonarr, Radarr, Prowlarr, Seerr, or RdtClient.

---

## Verified Home Server Port & Path Map

| Service | Host Port -> Container Port | Persistent Bind Mounts / Notes |
| :--- | :--- | :--- |
| **`loc-al` (NEW)** | **`0.0.0.0:3080->3080/tcp`** | `D:/Jellyserve/loc.al/media:/data/media` (build context `D:/Jellyserve/loc.al/src`, `4G` memory limit, Tugtainer-protected) |
| **`loc-al-db` (NEW)** | Internal `5432/tcp` only | `D:/Jellyserve/loc.al/postgres:/var/lib/postgresql/data` (`postgres:17-alpine`, DB `loc_al`, user `loc_al`, Tugtainer-protected) |
| **`loc-al-redis` (NEW)** | Internal `6379/tcp` only | `D:/Jellyserve/loc.al/redis:/data` (`redis:7-alpine --appendonly yes`, Tugtainer-protected) |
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
> 1. Every Windows bind mount in `D:\Jellyserve\docker-compose.yml` **must** use forward slashes (`D:/Jellyserve/loc.al/...`), never backslashes (`D:\...`), so Tugtainer never throws `Cannot represent bind`.
> 2. Every loc.al service (`loc-al-db`, `loc-al-redis`, `loc-al`) **must** set `dev.quenary.tugtainer.protected: "true"` so Tugtainer never stops, removes, or auto-replaces local containers.

---

## First-Time Fresh Install (Recommended Automated Installer)

1. Clone this repository into `D:\Jellyserve\loc.al\src`:
   ```powershell
   git clone https://github.com/GeneYuus/loc.al.git "D:\Jellyserve\loc.al\src"
   ```
   *(If `D:\Jellyserve\loc.al\src` is empty, `install-jellyserve.ps1` can also clone it automatically.)*
2. Optionally pre-configure extra keys in `D:\Jellyserve\.env` (see `docker/.env.example`), such as `ARENA_ACCESS_TOKEN`, `ARENA_OAUTH_CLIENT_ID`, or `MINIFLUX_API_KEY`.
   *(If `LOC_AL_DB_PASSWORD`, `LOCAL_API_KEY`, or `SESSION_ENCRYPTION_KEY` are missing, `install-jellyserve.ps1` auto-generates strong random hex secrets in `D:\Jellyserve\.env` automatically without printing them to the console.)*
3. Open **PowerShell as Administrator** (so the Windows Firewall rule `"loc.al 3080"` is added automatically) and run:

```powershell
powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\loc.al\src\docker\install-jellyserve.ps1"
```

What the installer does automatically:
- Creates `D:\Jellyserve\loc.al\{src,postgres,redis,media}` if missing.
- Backs up `D:\Jellyserve\docker-compose.yml` to `D:\Jellyserve\docker-compose.yml.loc_al.<yyyyMMdd_HHmmss>.bak`.
- Idempotently injects `loc-al-db`, `loc-al-redis`, and `loc-al` under `services:` using UTF-8 without BOM and forward-slash Windows bind mounts.
- Validates syntax via `docker compose -f "D:\Jellyserve\docker-compose.yml" config --quiet` (auto-restoring the backup on failure).
- Auto-generates missing `LOC_AL_DB_PASSWORD`, `LOCAL_API_KEY`, and 32-byte `SESSION_ENCRYPTION_KEY` in `D:\Jellyserve\.env`.
- Builds and launches **only** `loc-al-db`, `loc-al-redis`, and `loc-al` without touching Jellyfin, Miniflux, Mealie, or Tracearr, then waits for `http://127.0.0.1:3080/api/health`.
- If elevated (`$isAdmin`), creates inbound Windows Firewall rule `"loc.al 3080"` (`TCP 3080`, `-Profile Any`); if non-elevated, prints a reminder for Tailscale phone access (`lukes-phone`, `100.115.99.89`).
- Verifies bind mounts and `dev.quenary.tugtainer.protected` labels via PowerShell-safe JSON inspection (`(docker inspect loc-al | ConvertFrom-Json)[0]`).

---

## Pulling Future GitHub Revisions (Two Easy Options)

### Option 1 — One-Command Local Git Pull + Rebuild (Default)

Whenever you push a new revision to GitHub (`main`), run one command in PowerShell on `media-server`:

```powershell
powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\loc.al\src\docker\update-jellyserve.ps1"
```

This script:
1. Checks that `D:\Jellyserve\loc.al\src` has no uncommitted edits, fetches `origin/main`, displays incoming commits, and runs `git pull --ff-only`.
2. Validates `D:\Jellyserve\docker-compose.yml` via `docker compose config --quiet`.
3. Rebuilds and restarts **only** `loc-al` (`docker compose up -d --build --no-deps loc-al`), keeping `loc-al-db`, `loc-al-redis`, and all Jellyserve containers uninterrupted.
4. Waits for `http://127.0.0.1:3080/api/health` (startup PostgreSQL migrations run automatically on boot) and confirms `dev.quenary.tugtainer.protected=true`.

Useful flags:
- `-NoCache` — force a clean Docker build (`docker compose build --no-cache loc-al`).
- `-SkipPull` — rebuild from local uncommitted edits without running `git pull`.
- `-Branch <name>` — track a different Git branch.

### Option 2 — Zero-Build GHCR Prebuilt Images (Optional)

This repository includes `.github/workflows/docker-publish.yml`, which automatically builds and publishes `ghcr.io/geneyuus/loc.al:latest` (plus `sha-<short>` and semver tags) to GitHub Container Registry on every push to `main` or `v*` tag.

To switch Jellyserve from local builds to fast GHCR pulls:
1. Ensure the GitHub Actions workflow has run at least once (and set the GHCR package visibility to Public, or run `docker login ghcr.io` on `media-server` for private packages).
2. Add this line to `D:\Jellyserve\.env`:
   ```env
   LOC_AL_IMAGE=ghcr.io/geneyuus/loc.al:latest
   ```
3. Update anytime with zero local compile time:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "D:\Jellyserve\loc.al\src\docker\update-jellyserve.ps1" -PullImage
   ```

---

## Manual Compose Setup (Alternative)

If you prefer editing `D:\Jellyserve\docker-compose.yml` directly:

1. Create directories and back up Compose:
   ```powershell
   foreach ($sub in @("src", "postgres", "redis", "media")) {
     New-Item -ItemType Directory -Force -Path "D:\Jellyserve\loc.al\$sub" | Out-Null
   }
   $ts = Get-Date -Format "yyyyMMdd_HHmmss"
   Copy-Item "D:\Jellyserve\docker-compose.yml" "D:\Jellyserve\docker-compose.yml.loc_al.$ts.bak"
   ```
2. Paste the three services from `docker/docker-compose.snippet.yml` under `services:` in `D:\Jellyserve\docker-compose.yml`.
3. Validate syntax and launch only loc.al:
   ```powershell
   docker compose -f "D:\Jellyserve\docker-compose.yml" config --quiet
   docker compose -f "D:\Jellyserve\docker-compose.yml" up -d --build loc-al-db loc-al-redis loc-al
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
   $c = (docker inspect loc-al | ConvertFrom-Json)[0]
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
   - **Chrome / Edge:** Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `D:\Jellyserve\loc.al\src\extension`.
   - **Waterfox / Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `D:\Jellyserve\loc.al\src\extension\manifest.json`.
   - Set Server URL to `http://100.78.162.22:3080`, paste `LOCAL_API_KEY` from `D:\Jellyserve\.env`, and save.

---

## Troubleshooting

### Windows NAT: `port is already allocated` on `3080`
If Docker Desktop on Windows throws `Bind for 0.0.0.0:3080 failed: port is already allocated` even when nothing is listening on `3080`, Windows Hyper-V / WinNAT has temporarily reserved the port range. Run the following in an **Administrator PowerShell**, then re-run `up -d`:

```powershell
net stop winnat
net start winnat
docker compose -f "D:\Jellyserve\docker-compose.yml" up -d loc-al-db loc-al-redis loc-al
```
