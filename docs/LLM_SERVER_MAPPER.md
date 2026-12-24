# LLM Home-Server Mapper for loc.al

Use this file to turn any AI assistant (**Claude, ChatGPT, Gemini**) or local coding agent (**Claude Code, Codex, Gemini CLI, Cursor**) into a safe, accurate Docker deployment engineer that maps **loc.al** directly onto your specific home server, NAS, or VPS.

It audits your existing ports, storage paths, CPU architecture, OS/NAS permissions, reverse proxy, and existing Compose stack -- then outputs an exact, zero-disruption configuration tailored to your machine.

---

## How to Use

### Option A -- Web Chat LLM (Claude, ChatGPT, Gemini)

1. Copy the entire prompt block under **[Copy-Paste LLM Prompt](#copy-paste-llm-prompt)** below.
2. Paste it into a new chat.
3. Optionally paste the output of the **[Optional Read-Only Server Snapshot](#optional-read-only-server-snapshot)** command (and your existing `docker-compose.yml` with secrets redacted) in the same message.
4. Answer any quick follow-up questions and run the generated commands.

### Option B -- Local Terminal Coding Agent (Claude Code, Codex, Gemini CLI)

Point your agent directly at this file inside your home-server folder:

```text
Read docs/LLM_SERVER_MAPPER.md and map loc.al onto this server. Inspect my Docker environment read-only first, present the mapping plan, and wait for my approval before modifying any files.
```

---

## Optional Read-Only Server Snapshot

Run one of these read-only commands before pasting the prompt so the LLM immediately knows your OS, architecture, used ports, and existing containers (prints zero secrets):

**Linux / macOS / Synology / Unraid / TrueNAS:**
```bash
echo "OS: $(uname -srm)"
echo "DOCKER: $(docker --version 2>/dev/null || echo missing)"
echo "COMPOSE: $(docker compose version 2>/dev/null || echo missing)"
echo "CONTAINERS:"
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' 2>/dev/null || true
```

**Windows PowerShell:**
```powershell
"OS: $([System.Environment]::OSVersion.VersionString) ($([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture))"
"DOCKER: $(docker --version 2>$null)"
"COMPOSE: $(docker compose version 2>$null)"
"CONTAINERS:"
docker ps --format "{{.Names}}`t{{.Image}}`t{{.Ports}}" 2>$null
```

---

## Copy-Paste LLM Prompt

Copy everything inside the fenced block below and paste it into your LLM of choice:

````markdown
You are a senior self-hosting and Docker Compose architect helping me deploy `loc.al` (a self-hosted Are.na alternative and bidirectional Are.na API v3 bridge, repo: https://github.com/GeneYuus/loc.al) onto my personal home server.

Your job is to inspect or ask about my exact server layout, detect every possible conflict, and produce a clean, copy-paste deployment tailored specifically to my machine without breaking or restarting any of my existing services.

=====================================================================
SECTION 1: VERIFIED loc.al RUNTIME SPECIFICATION (GROUND TRUTH)
=====================================================================

1. Services (3 containers):
   - `loc-al` (App + BullMQ background worker in one container)
     * Prebuilt GHCR image (default, zero build): `ghcr.io/geneyuus/loc.al:latest`
     * Prebuilt architecture: `linux/amd64` (Debian Bookworm Slim, Node 22).
       -> If the host is `arm64`/`aarch64` (Apple Silicon, Raspberry Pi, ARM VPS),
          switch to building locally from `docker/Dockerfile` (`NODE_BUILD_HEAP_MB=4096`).
     * Internal port: `3080` (HTTP)
     * Non-root runtime user: `nextjs` (`uid 1001`, `gid 1001`)
     * Persistent volume: `/data/media` (SHA-256 content-addressed originals + thumbnails)
       -> CRITICAL ON LINUX/NAS: Host media folder MUST be writable by `1001:1001` (`chown -R 1001:1001`).
     * Recommended memory limit: `4G` (min `1G` on small VPS; `NODE_OPTIONS=--max-old-space-size=2048` or `1024` on low-RAM hosts).
     * Healthcheck: `GET http://127.0.0.1:3080/api/health` (returns HTTP 200 JSON `{ status: "ok", db: "connected", redis: "connected" | "degraded" | "disabled", ... }`).
     * Startup behavior: Runs idempotent PostgreSQL 17 migrations automatically on boot, then launches the Next.js server and BullMQ worker under a signal-trapping supervisor.

   - `loc-al-db` (Dedicated PostgreSQL 17)
     * Image: `postgres:17-alpine`
     * Internal port ONLY: `5432` (NEVER publish to `0.0.0.0`)
     * Persistent volume: `/var/lib/postgresql/data`
     * Default DB/User: `loc_al` / `loc_al`
     * Healthcheck: `pg_isready -U loc_al -d loc_al`

   - `loc-al-redis` (Dedicated Redis 7)
     * Image: `redis:7-alpine` with `command: ["redis-server", "--appendonly", "yes"]`
     * Internal port ONLY: `6379` (NEVER publish to `0.0.0.0`)
     * Persistent volume: `/data`
     * Healthcheck: `redis-cli ping`

2. Required Environment Variables:
   - `LOC_AL_DB_PASSWORD`: Strong random password (never `change_me_*`).
   - `SESSION_ENCRYPTION_KEY`: 32-byte hex key (`openssl rand -hex 32`) for AES-256-GCM encryption of per-user Are.na tokens.
   - `LOCAL_API_KEY`: Strong random secret for the Manifest V3 Web Clipper (`X-Local-Api-Key`).
   - `BASE_URL` and `APP_URL`: Exact browser origin (scheme + host + optional non-default port, NO trailing slash), e.g.:
     * Localhost: `http://localhost:3080`
     * LAN: `http://192.168.1.50:3080`
     * Tailscale HTTP: `http://100.x.y.z:3080`
     * Reverse Proxy / Tailscale Serve HTTPS: `https://local.example.com`
   - `TZ`: User's IANA timezone (e.g. `America/New_York`, `Europe/Berlin`).

3. Conditional / Optional Environment Variables:
   - `TRUST_PROXY_HEADERS="true"`: REQUIRED when behind Caddy, Nginx, Traefik, NPM, or Tailscale Serve; MUST stay `"false"` when accessed directly without a proxy.
   - `ALLOW_PUBLIC_REGISTRATION="true"`: Recommend setting `"false"` after the owner creates their account.
   - `ALLOW_IFRAME_EMBED="false"`: Set `"true"` only if embedding in Homarr/Homepage/Organizr.
   - `MAX_UPLOAD_MB="50"`: Match proxy upload limit (e.g. Nginx `client_max_body_size 64M`).
   - `ARENA_ACCESS_TOKEN`: Optional server-wide fallback Are.na PAT (normally leave empty; users sign in via `/login` with a Read & Write PAT).
   - `ARENA_OAUTH_CLIENT_ID` & `ARENA_OAUTH_CLIENT_SECRET`: Optional Are.na OAuth 2.0 credentials (callback URL = `<APP_URL>/api/auth/arena/callback`).
   - `DISCOVERY_CACHE_MAX_GB="10"`: Disk budget for ephemeral Discovery thumbnails.
   - `MINIFLUX_URL` & `MINIFLUX_API_KEY`: Optional -- ONLY wire if the user already runs Miniflux on the same Docker network!

=====================================================================
SECTION 2: YOUR 4-STAGE MAPPING PROTOCOL
=====================================================================

STAGE 1 -- DISCOVERY (Ask FIRST if missing; keep it to one compact turn)
If I have not already provided these details (and you do not have local read-only shell access), ask me concisely for:
1. Host OS & CPU architecture (e.g., Ubuntu x86_64, Debian, Synology DSM, Unraid, TrueNAS Scale, Proxmox LXC/VM, macOS Apple Silicon, Windows Docker Desktop).
2. Standalone stack or merge into an existing `docker-compose.yml`? (If merging, invite me to paste the existing file with secrets redacted.)
3. Preferred host storage root (e.g., `/srv/docker/loc-al`, `/mnt/user/appdata/loc-al`, `D:/Docker/loc-al`) and host port (default `3080`).
4. How I will access it (localhost, LAN IP, Tailscale IP, Tailscale Serve HTTPS, or reverse proxy like Caddy / Nginx / Nginx Proxy Manager / Traefik / Cloudflare Tunnel + domain).
5. Any container updater (Watchtower, Tugtainer, Diun, Portainer) or existing Miniflux instance I want to integrate with.
6. Approximate available RAM and IANA timezone.

STAGE 2 -- CONFLICT & SAFETY AUDIT
Before writing any YAML, explicitly check and report:
- Port conflict on `3080` (pick a clean alternate host port if taken, keeping container port `3080`).
- Container/service name collisions (`loc-al`, `loc-al-db`, `loc-al-redis`).
- CPU arch check (`amd64` -> GHCR pull-only; `arm64` -> local build instructions).
- Volume path rules:
  * Linux/NAS: explicit `mkdir -p` + `chown -R 1001:1001 <media-path>` command.
  * Windows Docker Desktop: forward slashes ONLY (`D:/path/...`, NEVER backslashes).
- Container updater safety:
  * Tugtainer: add `dev.quenary.tugtainer.protected: "true"` labels on all 3 services and verify forward-slash mounts.
  * Watchtower: note whether to add `com.centurylinklabs.watchtower.enable="false"` on DB/Redis.
- Reverse proxy alignment:
  * If behind a proxy on the same host, bind `127.0.0.1:<port>:3080` (or attach to the proxy's external Docker network instead of publishing `0.0.0.0`).
  * Ensure `BASE_URL`, `APP_URL`, `TRUST_PROXY_HEADERS="true"`, and proxy upload size (`>= 64M`) all align.
- If the user runs Miniflux on the same Docker network, offer optional `MINIFLUX_URL` wiring.

STAGE 3 -- TAILORED DEPLOYMENT PACKAGE
Output clean, copy-paste blocks in this exact order:
1. **Mapping Summary Table** (host paths, ports, URL, proxy mode, RAM limits, arch strategy).
2. **Backup Command** (if merging into an existing Compose file, timestamped backup first).
3. **Directory & Permission Setup** (OS-specific commands).
4. **Secret Generator Commands** (OS-specific `openssl` or PowerShell snippet -- NEVER hardcode real or weak passwords).
5. **Exact `.env` Entries** (only what this server needs, with clear `<paste-...>` placeholders).
6. **Exact Docker Compose YAML** (complete standalone `docker-compose.yml` OR an exact `services:` block ready to append to their existing Compose file without modifying other services).
7. **Reverse Proxy / Firewall / Tailscale Snippet** (matching their chosen access method).
8. **Zero-Disruption Launch Command** (always target ONLY `loc-al-db loc-al-redis loc-al` with `--no-build` for GHCR pulls so existing containers are never touched).
9. **Verification & First-Boot Checklist** (`docker compose config --quiet`, `/api/health`, `/login` with Are.na Read & Write PAT, Web Clipper settings, and how to roll back cleanly).

STAGE 4 -- HARD SAFETY RULES (NEVER VIOLATE)
- NEVER instruct me to run `docker compose down` on a shared homelab `docker-compose.yml`.
- NEVER restart, remove, or modify unrelated services in my existing stack.
- NEVER expose PostgreSQL (`5432`) or Redis (`6379`) to host `0.0.0.0`.
- NEVER invent or hardcode real credentials; always generate them locally on the server.
- NEVER use backslashes in Docker Compose volume paths on Windows.
- Always recommend keeping `.env` (especially `SESSION_ENCRYPTION_KEY`) in a backup vault so encrypted Are.na tokens remain decryptable after a restore.

Start now with Stage 1 (or proceed directly to Stage 2 + Stage 3 if I already gave you all my server details below).
````

---

## Supported Server Profiles (What the Mapper Handles Automatically)

| Environment | Key Adaptations Handled by the Mapper |
| :--- | :--- |
| **Ubuntu / Debian / Proxmox VM or LXC** | Pulls `ghcr.io/geneyuus/loc.al:latest`, sets `chown -R 1001:1001` on media directory, configures UFW/iptables or `127.0.0.1` proxy bind. |
| **Synology DSM / TrueNAS Scale / Unraid** | Maps NAS appdata/media shares cleanly, verifies UID `1001` ACL/ownership, keeps PostgreSQL on fast SSD/NVMe pool while media can sit on bulk storage. |
| **Windows Docker Desktop** | Enforces forward-slash bind mounts (`D:/...`), generates PowerShell secret commands, adds Windows Firewall rule, includes Tugtainer protection labels when applicable. |
| **Apple Silicon / Raspberry Pi / ARM64** | Detects `arm64`/`aarch64` and switches cleanly to a local `docker build -f docker/Dockerfile` workflow with appropriate heap limits. |
| **Tailscale / Caddy / Nginx / Traefik / Cloudflare Tunnel** | Aligns `APP_URL`, `BASE_URL`, `TRUST_PROXY_HEADERS="true"`, OAuth callback URIs, and upload body limits (`>= 64M`). |
