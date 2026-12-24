# Generic Docker Setup Guide for loc.al

Deploy **loc.al** on any Docker host -- Linux (Ubuntu, Debian, Fedora, Arch), macOS, Windows Docker Desktop, Synology DSM, Unraid, TrueNAS Scale, or Proxmox -- using the prebuilt GitHub Container Registry image (`ghcr.io/geneyuus/loc.al:latest`).

> **Integrating into an existing home server stack?**
> See [docs/LLM_SERVER_MAPPER.md](LLM_SERVER_MAPPER.md) for a ready-to-paste prompt that lets Claude, ChatGPT, or Gemini inspect your existing `docker-compose.yml`, detect port/path conflicts, and generate an exact drop-in configuration.
>
> **Deploying on Windows Jellyserve + Tugtainer?**
> See [DEPLOY_JELLYSERVE.md](../DEPLOY_JELLYSERVE.md) for the dedicated PowerShell installer and updater.

---

## 1. Prerequisites

- **Docker Engine 24+** and **Docker Compose v2** (`docker compose version`)
- **CPU Architecture**:
  - `linux/amd64` (`x86_64`): Prebuilt images on `ghcr.io/geneyuus/loc.al:latest` pull and start immediately with zero build time.
  - `linux/arm64` (Apple Silicon, Raspberry Pi 5, Oracle ARM): Build locally from source in one command (see [Section 9: Building Locally](#9-building-locally-arm64-or-custom-builds)).
- **Memory**: Minimum `1 GB` available RAM; `2 GB - 4 GB` recommended for large Are.na channel mirrors and Sharp image processing.
- **Disk**: Plan space for `/data/media` (your permanent local image/PDF archive) plus PostgreSQL and Redis data.

---

## 2. Two-Minute Fresh Install

### Step 1: Create a Deployment Directory

```bash
mkdir -p ~/loc-al
cd ~/loc-al
```

Download the standalone Compose file and environment template:

```bash
curl -fsSLO https://raw.githubusercontent.com/GeneYuus/loc.al/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/GeneYuus/loc.al/main/.env.example -o .env
```

### Step 2: Prepare Persistent Directories & Permissions

The `loc-al` container runs as a hardened non-root user (`nextjs`, `uid 1001`, `gid 1001`).

**Linux / NAS (Synology, Unraid, TrueNAS, Proxmox):**

```bash
mkdir -p ./data/postgres ./data/redis ./data/media
sudo chown -R 1001:1001 ./data/media
```

**macOS / Windows Docker Desktop:**

```bash
mkdir -p data/postgres data/redis data/media
```

*(On Windows, if you customize `LOC_AL_DATA_DIR`, always use forward slashes such as `D:/Docker/loc-al/data`.)*

### Step 3: Generate Secrets & Edit `.env`

Generate three strong random secrets:

**Linux / macOS:**
```bash
echo "LOC_AL_DB_PASSWORD=$(openssl rand -hex 24)"
echo "SESSION_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "LOCAL_API_KEY=$(openssl rand -hex 24)"
```

**Windows PowerShell:**
```powershell
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
foreach ($k in @(
  @{ Name = "LOC_AL_DB_PASSWORD"; Bytes = 24 },
  @{ Name = "SESSION_ENCRYPTION_KEY"; Bytes = 32 },
  @{ Name = "LOCAL_API_KEY"; Bytes = 24 }
)) {
  $b = New-Object byte[] $k.Bytes
  $rng.GetBytes($b)
  "{0}={1}" -f $k.Name, ([System.BitConverter]::ToString($b) -replace "-", "").ToLowerInvariant()
}
```

Open `.env` and set at minimum:

```env
TZ="America/New_York"
LOC_AL_PORT="3080"
LOC_AL_DATA_DIR="./data"

BASE_URL="http://localhost:3080"
APP_URL="http://localhost:3080"

LOC_AL_DB_PASSWORD="<paste-generated-48-hex-password>"
SESSION_ENCRYPTION_KEY="<paste-generated-64-hex-key>"
LOCAL_API_KEY="<paste-generated-48-hex-key>"
```

Replace `http://localhost:3080` with the exact URL you use in your browser (for example `http://192.168.1.50:3080`, `http://100.x.y.z:3080`, or `https://local.example.com`).

### Step 4: Start the Stack

```bash
docker compose up -d
```

Watch the startup logs (idempotent PostgreSQL 17 migrations run automatically on boot):

```bash
docker compose logs -f loc-al
```

### Step 5: Verify Health

```bash
curl -fsS http://localhost:3080/api/health
```

Expected response (HTTP `200`):

```json
{
  "status": "ok",
  "mode": "production",
  "db": "connected",
  "redis": "connected",
  "latencyMs": 2,
  "version": "0.1.0"
}
```

Open **`http://localhost:3080`** (or your configured `APP_URL`) in a browser!

---

## 3. First-Boot Sign-In & Are.na Connection

1. Navigate to **`/login`** (or click **Sign in** in the top-right corner).
2. **Option A -- Zero-Config Are.na Personal Access Token (Recommended)**:
   - Open `https://www.are.na/settings/personal-access-tokens`.
   - Create a token with **Read & Write** permissions.
   - Paste it into **Are.na Access Token (Read & Write)** on `/login` and click **Continue with token**.
   - `loc.al` verifies your identity, encrypts the token at rest with `SESSION_ENCRYPTION_KEY`, mirrors your profile/avatar locally, and begins syncing.
3. **Option B -- Self-Hosted Are.na OAuth 2.0**:
   - Follow [docs/ARENA_SELF_HOSTED_AUTH.md](ARENA_SELF_HOSTED_AUTH.md) to register an Are.na OAuth app and set `ARENA_OAUTH_CLIENT_ID` and `ARENA_OAUTH_CLIENT_SECRET`.
4. **Option C -- Local-Only Mode (No Are.na Account Required)**:
   - Open `/setup` or expand **Local password sign-in** on `/login` to create a local account.

Once you have created your account(s) on a single-user or family server, you can lock down new signups by setting `ALLOW_PUBLIC_REGISTRATION="false"` in `.env` and recreating `loc-al`.

---

## 4. Environment Variable Reference

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `LOC_AL_DB_PASSWORD` | **Yes** | -- | PostgreSQL password for user `loc_al`. Never leave `change_me_*` in production. |
| `SESSION_ENCRYPTION_KEY` | **Yes** | -- | 32-byte hex key (`openssl rand -hex 32`) used for AES-256-GCM encryption of stored Are.na tokens. |
| `LOCAL_API_KEY` | Recommended | -- | Shared secret (`X-Local-Api-Key`) for the Manifest V3 Web Clipper and external API calls. |
| `BASE_URL` / `APP_URL` | **Yes** | `http://localhost:3080` | Exact browser origin where you open `loc.al` (used for CSRF checks and OAuth callback URIs). |
| `LOC_AL_PORT` | No | `3080` | Host port mapped to container port `3080`. |
| `LOC_AL_BIND_HOST` | No | `0.0.0.0` | Host bind interface (set `127.0.0.1` if exposing exclusively through a local reverse proxy). |
| `LOC_AL_DATA_DIR` | No | `./data` | Host folder holding `postgres/`, `redis/`, and `media/` subdirectories. |
| `TZ` | No | `UTC` | IANA timezone (e.g. `America/New_York`, `Europe/London`, `Asia/Tokyo`). |
| `LOC_AL_IMAGE` | No | `ghcr.io/geneyuus/loc.al:latest` | Container image tag. Pin to `:sha-<7char>` or `:vX.Y.Z` for deterministic releases. |
| `LOC_AL_MEMORY_LIMIT` | No | `4G` | Docker memory limit for the `loc-al` container. |
| `LOC_AL_NODE_OPTIONS` | No | `--max-old-space-size=2048` | Node.js V8 heap ceiling inside the container. |
| `MAX_UPLOAD_MB` | No | `50` | Maximum single-file upload size in MB for `/api/blocks`. |
| `ALLOW_PUBLIC_REGISTRATION` | No | `true` | Set to `"false"` after initial setup to disable new local registrations. |
| `ARENA_ACCESS_TOKEN` | No | empty | Optional server-wide fallback Are.na PAT for public bridging. |
| `ARENA_OAUTH_CLIENT_ID` / `_SECRET` | No | empty | Optional Are.na OAuth 2.0 application credentials. |
| `DISCOVERY_CACHE_MAX_GB` | No | `10` | Disk budget (GB) for ephemeral Discovery feed thumbnails. |
| `MINIFLUX_URL` / `MINIFLUX_API_KEY` | No | empty | Optional self-hosted Miniflux RSS bridge (opt-in on Settings). |
| `TRUST_PROXY_HEADERS` | Behind proxy | `false` | Set `"true"` **only** behind a trusted reverse proxy setting `X-Forwarded-Proto`/`X-Forwarded-Host`. |
| `ALLOW_IFRAME_EMBED` | No | `false` | Set `"true"` only if embedding `loc.al` inside a dashboard iframe (e.g. Homarr/Homepage). |

---

## 5. Reverse Proxy & Remote Access Recipes

Whenever you put `loc.al` behind HTTPS termination, update `.env`:

```env
BASE_URL="https://local.example.com"
APP_URL="https://local.example.com"
TRUST_PROXY_HEADERS="true"
```

Then recreate `loc-al`:

```bash
docker compose up -d --force-recreate --no-deps loc-al
```

### Caddy (`Caddyfile`)

```caddyfile
local.example.com {
  reverse_proxy 127.0.0.1:3080
}
```

### Nginx

```nginx
server {
  listen 443 ssl http2;
  server_name local.example.com;

  # Match or exceed MAX_UPLOAD_MB (default 50M)
  client_max_body_size 64M;

  location / {
    proxy_pass http://127.0.0.1:3080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_read_timeout 120s;
  }
}
```

### Traefik (Docker Labels on `loc-al`)

```yaml
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.loc-al.rule=Host(`local.example.com`)"
      - "traefik.http.routers.loc-al.entrypoints=websecure"
      - "traefik.http.routers.loc-al.tls.certresolver=letsencrypt"
      - "traefik.http.services.loc-al.loadbalancer.server.port=3080"
```

### Tailscale Serve (Automatic Private HTTPS)

```bash
tailscale serve --bg http://127.0.0.1:3080
```

Then set `BASE_URL` and `APP_URL` to `https://<machine>.<tailnet>.ts.net` and `TRUST_PROXY_HEADERS="true"`.

---

## 6. Updating loc.al

Pull the latest GHCR release and recreate only `loc-al` (PostgreSQL and Redis remain online):

```bash
docker compose pull loc-al
docker compose up -d --no-build --force-recreate --no-deps loc-al
```

Verify the deployed version and health:

```bash
curl -fsS http://localhost:3080/api/health
```

---

## 7. Backup & Restore

Everything that matters lives in three places:

1. **PostgreSQL database (`loc_al`)** -- channels, blocks, connections, users, encrypted tokens, sync logs.
2. **Media directory (`${LOC_AL_DATA_DIR}/media`)** -- SHA-256 verified original files and WebP thumbnails.
3. **`.env`** -- especially `SESSION_ENCRYPTION_KEY` (required to decrypt stored Are.na credentials after restore!).

### Create a Consistent Backup

```bash
mkdir -p ./backups
STAMP=$(date +%Y%m%d-%H%M%S)

# 1. Logical PostgreSQL dump
docker compose exec -T loc-al-db pg_dump -U loc_al -d loc_al --format=custom > "./backups/loc-al-db-${STAMP}.dump"

# 2. Archive local media store
tar -czf "./backups/loc-al-media-${STAMP}.tar.gz" -C "${LOC_AL_DATA_DIR:-./data}" media

# 3. Copy .env to an encrypted / offline backup vault (NEVER commit to Git)
```

### Restore from Backup

```bash
# Restore database (with loc-al stopped and loc-al-db running)
docker compose stop loc-al
cat ./backups/loc-al-db-YYYYMMDD-HHMMSS.dump | docker compose exec -T loc-al-db pg_restore -U loc_al -d loc_al --clean --if-exists

# Restore media files and ownership
tar -xzf ./backups/loc-al-media-YYYYMMDD-HHMMSS.tar.gz -C "${LOC_AL_DATA_DIR:-./data}"
sudo chown -R 1001:1001 "${LOC_AL_DATA_DIR:-./data}/media"

# Start loc-al
docker compose start loc-al
```

---

## 8. Web Clipper Setup

1. Clone or download this repository's `extension/` folder.
2. Load it in your browser:
   - **Chrome / Edge / Brave**: `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select `extension/`.
   - **Firefox / Waterfox**: `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on** -> select `extension/manifest.json`.
3. Open the extension popup -> click **Server Settings** -> enter your `loc.al` URL and `LOCAL_API_KEY` -> click **Save & Refresh Channels**.

---

## 9. Building Locally (ARM64 or Custom Builds)

The published GHCR image currently targets `linux/amd64`. On ARM64 hosts (Apple Silicon, Raspberry Pi, ARM VPS) or when testing local code edits, build directly from the repository:

```bash
git clone https://github.com/GeneYuus/loc.al.git
cd loc.al
docker build -f docker/Dockerfile --build-arg NODE_BUILD_HEAP_MB=4096 -t loc.al:local .
```

Then set `LOC_AL_IMAGE="loc.al:local"` in `.env` and run `docker compose up -d`.

---

## 10. Troubleshooting

### `Warning: MEDIA_ROOT (/data/media) is not writable by uid 1001`
The container runs as `uid 1001` (`nextjs`), not `root`. Fix host ownership on Linux/NAS:
```bash
sudo chown -R 1001:1001 ./data/media
docker compose restart loc-al
```

### Port `3080` Already in Use
Set a free port in `.env`, update `BASE_URL` / `APP_URL`, and restart:
```env
LOC_AL_PORT="3085"
BASE_URL="http://localhost:3085"
APP_URL="http://localhost:3085"
```
On Windows Docker Desktop, if `port is already allocated` appears even when nothing uses `3080`, restart WinNAT in an Administrator PowerShell:
```powershell
net stop winnat
net start winnat
docker compose up -d
```

### Login Loops or CSRF Errors Behind a Reverse Proxy
Verify all three match:
1. `APP_URL` and `BASE_URL` in `.env` match the exact browser origin (scheme + domain + port, no trailing slash).
2. `TRUST_PROXY_HEADERS="true"` is set when behind Caddy, Nginx, Traefik, or Tailscale Serve.
3. Your proxy forwards `Host`, `X-Forwarded-Host`, and `X-Forwarded-Proto`.

### `/api/health` Shows `"redis": "degraded"`
`loc.al` automatically falls back to in-memory caching when Redis is unreachable so browsing still works, but BullMQ background sync jobs pause until Redis recovers. Check `docker compose logs loc-al-redis` and ensure `REDIS_URL="redis://loc-al-redis:6379"` matches your Redis service name.
