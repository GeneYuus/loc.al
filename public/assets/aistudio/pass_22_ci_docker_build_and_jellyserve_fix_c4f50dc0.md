# Pass 22 — Fix Docker Buildx Failure, Upgrade GitHub Actions to Node.js 24 & Harden Jellyserve PowerShell Installer

## Priority & Scope
**Critical P0 infrastructure pass.** Fixes the two CI/CD build-and-push errors blocking `ghcr.io/geneyuus/loc.al:latest`, decouples the BullMQ worker bundle from `next/server`, restores `motion` bundle optimization, and repairs the Windows PowerShell 5.1 syntax bug in `docker/install-jellyserve.ps1` for the `media-server` (`D:\Jellyserve`) target.

---

## Root Causes Diagnosed (Commit `dcd7d2f`)

| Issue | Exact Root Cause | Impact |
| :--- | :--- | :--- |
| **1. `docker/build-push-action` failed (`exit code: 1`)** | Commit `dcd7d2f` added a 7,157-line `package-lock.json` generated on Debian/glibc (AI Studio). It contains only `*-linux-x64-gnu` native binaries (`@next/swc-linux-x64-gnu`, `@tailwindcss/oxide-linux-x64-gnu`, `lightningcss-linux-x64-gnu`, `@img/sharp-linux-x64`) and **zero `musl` binaries**. When `docker/Dockerfile` (`FROM node:22-alpine`) ran `npm ci`, Alpine/musl native bindings were never installed, crashing `npm run build`. | Every GitHub Actions Docker build and local Alpine build fails at Stage 3 (`builder`). |
| **2. GitHub Actions Node.js 20 deprecation** | `.github/workflows/docker-publish.yml` pins `actions/checkout@v4`, `docker/setup-buildx-action@v3`, `docker/login-action@v3`, `docker/metadata-action@v5`, and `docker/build-push-action@v6`, all targeting deprecated Node.js 20. | Forced runtime override warning now; future workflow breakage when Node 20 runners are removed. |
| **3. Worker bundle imports `next/server`** | `src/worker/index.ts` -> `src/lib/arena-bridge-core.ts` -> `src/lib/api-helpers.ts` -> `next/server`. Also `esbuild` is only a transitive dependency, not explicitly listed in `devDependencies`. | Fragile `worker.cjs` bundling and risk of `npx --no-install esbuild` failing if transitive deps shift. |
| **4. `motion` missing from `optimizePackageImports`** | Pass 21 re-added `"motion": "^15.0.2"` to `package.json`, but `next.config.ts` still omits `'motion'` from `experimental.optimizePackageImports`. | Larger client bundles and higher preview Webpack RAM usage. |
| **5. `install-jellyserve.ps1` PowerShell 5.1 `ParserError`** | `docker/install-jellyserve.ps1` contains 8 UTF-8 em-dash (`—`) characters without a BOM (lines 103, 137, 146, 294, 337, 383, 402, 409). Windows PowerShell 5.1 decodes BOM-less UTF-8 as Windows-1252, corrupting string delimiters and throwing `ParserError` on line 156+. | Fresh Jellyserve installs fail on `media-server`. |

---

## Required Changes

### 1. Fix Docker Build ABI Parity (`docker/Dockerfile`, `.dockerignore`, `package.json`)
- **Switch `docker/Dockerfile` base image from `node:22-alpine` to `node:22-bookworm-slim`** (or install cleanly without relying on a glibc-only lockfile on musl). Switching to `node:22-bookworm-slim` is preferred because:
  - It uses glibc, matching `package-lock.json`, `@next/swc-linux-x64-gnu`, `@tailwindcss/oxide-linux-x64-gnu`, `lightningcss-linux-x64-gnu`, and `sharp`/`libvips` prebuilds 1:1.
  - Replace `apk add --no-cache libc6-compat vips` with `apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libvips42 && rm -rf /var/lib/apt/lists/*`.
  - Update the `HEALTHCHECK` command to `curl -fsS http://127.0.0.1:3080/api/health >/dev/null || exit 1` (and update `docker/docker-compose.snippet.yml` healthcheck to match `curl -fsS`).
  - Keep non-root user `nextjs` (`groupadd --system --gid 1001 nodejs && useradd --system --uid 1001 --gid nodejs nextjs`), `PORT=3080`, `HOSTNAME=0.0.0.0`, `TZ=America/New_York`, `MEDIA_ROOT=/data/media`, `NODE_BUILD_HEAP_MB=4096`, and `entrypoint.sh` CRLF normalization.
- **Pin `esbuild` explicitly in `package.json` `devDependencies`** (matching the lockfile version) so `npx --no-install esbuild` is guaranteed deterministic in Stage 3 (`builder`).
- **Separate Stage 3 `RUN` steps** in `docker/Dockerfile` (`npm run build`, then `migrate.cjs`, then `worker.cjs`) so BuildKit logs immediately pinpoint which step fails if a regression ever occurs.

### 2. Upgrade GitHub Actions Workflow to Node.js 24-Native Actions (`.github/workflows/docker-publish.yml`)
Update all five action versions in `.github/workflows/docker-publish.yml`:
- `actions/checkout@v4` -> `actions/checkout@v6`
- `docker/setup-buildx-action@v3` -> `docker/setup-buildx-action@v4`
- `docker/login-action@v3` -> `docker/login-action@v4`
- `docker/metadata-action@v5` -> `docker/metadata-action@v6`
- `docker/build-push-action@v6` -> `docker/build-push-action@v7`

Keep `permissions: contents: read, packages: write`, `platforms: linux/amd64`, `NODE_BUILD_HEAP_MB=4096`, and `cache-from`/`cache-to: type=gha`.

### 3. Decouple Worker Bundle from `next/server` & Optimize `motion`
- Create `src/lib/db-bootstrap.ts` containing `ensureDbAndOwner()` with zero `next/*` or `server-only` imports.
- Re-export `ensureDbAndOwner` from `src/lib/api-helpers.ts` for backwards compatibility with API routes.
- Update `src/lib/arena-bridge-core.ts` (and any other worker-reachable lib) to import `ensureDbAndOwner` from `@/lib/db-bootstrap` instead of `@/lib/api-helpers`.
- Verify that `src/worker/index.ts` and `src/db/migrate.ts` have **zero** transitive imports of `next/*` or `server-only`.
- In `next.config.ts`, add `'motion'` to `experimental.optimizePackageImports`: `['@aredotna/icons', 'lucide-react', 'motion']`.

### 4. Repair `docker/install-jellyserve.ps1` & Preserve Jellyserve Target Invariants
- Replace every non-ASCII character (all 8 UTF-8 em-dashes `—`) in `docker/install-jellyserve.ps1` with pure ASCII `-`.
- Verify `docker/install-jellyserve.ps1` and `docker/update-jellyserve.ps1` contain **zero bytes > 127**.
- Preserve all Jellyserve target invariants (`media-server`, `100.78.162.22`, `D:\Jellyserve\docker-compose.yml`):
  - Services: `loc-al-db`, `loc-al-redis`, `loc-al`
  - All three services carry `dev.quenary.tugtainer.protected: "true"`
  - Forward-slash Windows bind mounts (`D:/Jellyserve/loc.al/src`, `D:/Jellyserve/loc.al/postgres`, `D:/Jellyserve/loc.al/redis`, `D:/Jellyserve/loc.al/media`)
  - Optional `-UseNamedPostgresVolume` switch in `install-jellyserve.ps1` (creating `loc_al_postgres:/var/lib/postgresql/data`) as a clean 1-flag fallback if Docker Desktop WSL2 NTFS bind mounts hit `chmod` permission errors during `initdb`
  - Published port `0.0.0.0:3080:3080`, `BASE_URL: "http://100.78.162.22:3080"`, `MINIFLUX_URL: "http://miniflux:8080"`, `TZ: America/New_York`, and Windows Firewall rule `"loc.al 3080"` gated behind `$isAdmin`.

---

## Verification Checklist
1. Add unit test `src/lib/pass22.test.ts` asserting:
   - Zero `next/*` or `server-only` transitive imports reachable from `src/worker/index.ts` and `src/db/migrate.ts`.
   - Zero non-ASCII bytes (`> 0x7F`) in `docker/install-jellyserve.ps1` and `docker/update-jellyserve.ps1`.
   - `.github/workflows/docker-publish.yml` references only Node 24-native action majors (`checkout@v6`, `setup-buildx-action@v4`, `login-action@v4`, `metadata-action@v6`, `build-push-action@v7`).
   - `docker/docker-compose.snippet.yml` preserves forward-slash mounts, `dev.quenary.tugtainer.protected: "true"` on all 3 services, and port `3080`.
2. Run `./node_modules/.bin/tsc --noEmit` -> exit `0`.
3. Run `bun test --conditions=react-server src/lib/*.test.ts` -> all tests pass.
4. Run `npm run lint` -> `0 errors, 0 warnings`.
5. Run `npm run build` -> succeeds cleanly.
6. Update `HANDOFF.md` with Pass 22 summary and exact verification outputs.
