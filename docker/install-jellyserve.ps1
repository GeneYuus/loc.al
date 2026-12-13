#Requires -Version 5.1
<#
.SYNOPSIS
    Idempotent, rollback-safe Windows installer for loc.al on Jellyserve.

.DESCRIPTION
    1. Creates D:\Jellyserve\ArenaLocal\{src,postgres,redis,media} if missing.
    2. Backs up D:\Jellyserve\docker-compose.yml with a timestamped .bak file.
    3. Injects arena-db, arena-redis, and arena-local into services: only if not
       already present, writing UTF-8 without BOM.
    4. Validates D:\Jellyserve\docker-compose.yml with `docker compose config --quiet`
       and automatically restores the backup if validation fails.
    5. Builds and launches ONLY arena-db, arena-redis, and arena-local so Jellyfin,
       Miniflux, Mealie, Tracearr, and *arr services stay completely untouched.
    6. Checks Administrator elevation before adding Windows Firewall rule "loc.al 3080"
       (Inbound TCP 3080, Profile Any); prints a yellow tip if non-elevated.
    7. Verifies bind mounts and `dev.quenary.tugtainer.protected` labels via PowerShell-safe
       `(docker inspect <container> | ConvertFrom-Json)[0]`.
#>

[CmdletBinding()]
param(
    [string]$ComposePath = "D:\Jellyserve\docker-compose.yml",
    [string]$ArenaBaseDir = "D:\Jellyserve\ArenaLocal",
    [switch]$SkipBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-Step {
    param([string]$Message)
    Write-Host "`n[loc.al] $Message" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Message)
    Write-Host "  [OK] $Message" -ForegroundColor Green
}

function Write-WarnTip {
    param([string]$Message)
    Write-Host "  [TIP] $Message" -ForegroundColor Yellow
}

# -----------------------------------------------------------------------------
# Step 1: Create D:\Jellyserve\ArenaLocal\{src,postgres,redis,media} if missing
# -----------------------------------------------------------------------------
Write-Step "Step 1/7 — Ensuring host directories exist under $ArenaBaseDir"
foreach ($sub in @("src", "postgres", "redis", "media")) {
    $targetDir = Join-Path $ArenaBaseDir $sub
    if (-not (Test-Path -LiteralPath $targetDir)) {
        New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
        Write-Ok "Created $targetDir"
    } else {
        Write-Ok "Exists  $targetDir"
    }
}

$srcDockerfile = Join-Path $ArenaBaseDir "src\docker\Dockerfile"
if (-not (Test-Path -LiteralPath $srcDockerfile)) {
    throw "Expected repository source at '$ArenaBaseDir\src' (missing $srcDockerfile). Copy the loc.al source files into '$ArenaBaseDir\src' first."
}

if (-not (Test-Path -LiteralPath $ComposePath)) {
    throw "Jellyserve Compose file not found at '$ComposePath'."
}

# -----------------------------------------------------------------------------
# Step 2: Back up D:\Jellyserve\docker-compose.yml
# -----------------------------------------------------------------------------
Write-Step "Step 2/7 — Backing up $ComposePath"
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backupPath = "$ComposePath.arena_local.$timestamp.bak"
Copy-Item -LiteralPath $ComposePath -Destination $backupPath -Force
Write-Ok "Backup saved to $backupPath"

# -----------------------------------------------------------------------------
# Step 3: Idempotently inject arena-db, arena-redis, and arena-local (UTF-8 no BOM)
# -----------------------------------------------------------------------------
Write-Step "Step 3/7 — Checking and injecting loc.al services into $ComposePath"

$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$originalContent = [System.IO.File]::ReadAllText($ComposePath, $utf8NoBom)

$hasArenaDb = $originalContent -match '(?m)^[ \t]{2}arena-db:\s*$'
$hasArenaRedis = $originalContent -match '(?m)^[ \t]{2}arena-redis:\s*$'
$hasArenaLocal = $originalContent -match '(?m)^[ \t]{2}arena-local:\s*$'

if ($hasArenaDb -and $hasArenaRedis -and $hasArenaLocal) {
    Write-Ok "All three loc.al services (arena-db, arena-redis, arena-local) are already present; skipping injection."
} elseif ($hasArenaDb -or $hasArenaRedis -or $hasArenaLocal) {
    throw "Partial loc.al services detected in $ComposePath (arena-db=$hasArenaDb, arena-redis=$hasArenaRedis, arena-local=$hasArenaLocal). Please reconcile manually against docker/docker-compose.snippet.yml before re-running."
} else {
    $arenaForwardBase = ($ArenaBaseDir -replace '\\', '/').TrimEnd('/')

    $servicesBlock = @"
  arena-db:
    image: postgres:17-alpine
    container_name: arena-db
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    environment:
      POSTGRES_USER: arena
      POSTGRES_PASSWORD: `${ARENA_DB_PASSWORD:-change_me_strong_password}
      POSTGRES_DB: arena_local
      TZ: America/New_York
    volumes:
      - $arenaForwardBase/postgres:/var/lib/postgresql/data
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
      - $arenaForwardBase/redis:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  arena-local:
    build:
      context: $arenaForwardBase/src
      dockerfile: docker/Dockerfile
      args:
        NODE_BUILD_HEAP_MB: "`${ARENA_LOCAL_BUILD_HEAP_MB:-4096}"
    image: loc.al:latest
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
        reservations:
          memory: 512M
        limits:
          memory: "`${ARENA_LOCAL_MEMORY_LIMIT:-4G}"
    environment:
      NODE_ENV: production
      NODE_OPTIONS: "`${ARENA_LOCAL_NODE_OPTIONS:---max-old-space-size=2048}"
      PORT: "3080"
      HOSTNAME: "0.0.0.0"
      TZ: America/New_York
      BASE_URL: "http://100.78.162.22:3080"
      DATABASE_URL: "postgresql://arena:`${ARENA_DB_PASSWORD:-change_me_strong_password}@arena-db:5432/arena_local"
      REDIS_URL: "redis://arena-redis:6379"
      MEDIA_ROOT: "/data/media"
      ARENA_ACCESS_TOKEN: "`${ARENA_ACCESS_TOKEN:-}"
      ARENA_USER_AGENT: "`${ARENA_USER_AGENT:-loc.al/1.0 (+http://100.78.162.22:3080)}"
      LOCAL_API_KEY: "`${LOCAL_NA_API_KEY:-change_me_clipper_key}"
      SESSION_ENCRYPTION_KEY: "`${SESSION_ENCRYPTION_KEY:-}"
      ALLOW_PUBLIC_REGISTRATION: "`${ALLOW_PUBLIC_REGISTRATION:-true}"
      ARENA_OAUTH_CLIENT_ID: "`${ARENA_OAUTH_CLIENT_ID:-}"
      ARENA_OAUTH_CLIENT_SECRET: "`${ARENA_OAUTH_CLIENT_SECRET:-}"
      DISCOVERY_CACHE_MAX_GB: "`${DISCOVERY_CACHE_MAX_GB:-10}"
      MINIFLUX_URL: "`${MINIFLUX_URL:-http://miniflux:8080}"
      MINIFLUX_API_KEY: "`${MINIFLUX_API_KEY:-}"
    volumes:
      - $arenaForwardBase/media:/data/media
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3080/api/health || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
"@

    $lines = $originalContent -split "\r?\n"
    $servicesStartIdx = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^services:\s*(#.*)?$') {
            $servicesStartIdx = $i
            break
        }
    }

    if ($servicesStartIdx -lt 0) {
        throw "Could not find a top-level 'services:' key in $ComposePath."
    }

    # Find the next top-level YAML key (e.g. volumes:, networks:, secrets:, configs:)
    $insertIdx = $lines.Count
    for ($i = $servicesStartIdx + 1; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^[A-Za-z0-9_-]+:\s*(#.*)?$') {
            $insertIdx = $i
            break
        }
    }

    $beforeLines = if ($insertIdx -gt 0) { $lines[0..($insertIdx - 1)] } else { @() }
    $afterLines = if ($insertIdx -lt $lines.Count) { $lines[$insertIdx..($lines.Count - 1)] } else { @() }

    $newLines = New-Object System.Collections.Generic.List[string]
    foreach ($l in $beforeLines) { $newLines.Add($l) }
    if ($newLines.Count -gt 0 -and $newLines[$newLines.Count - 1].Trim() -ne "") {
        $newLines.Add("")
    }
    foreach ($l in ($servicesBlock -split "\r?\n")) { $newLines.Add($l) }
    if ($afterLines.Count -gt 0) {
        $newLines.Add("")
        foreach ($l in $afterLines) { $newLines.Add($l) }
    }

    $updatedContent = ($newLines -join "`n").TrimEnd() + "`n"
    [System.IO.File]::WriteAllText($ComposePath, $updatedContent, $utf8NoBom)
    Write-Ok "Injected arena-db, arena-redis, and arena-local (UTF-8 without BOM)."
}

# -----------------------------------------------------------------------------
# Step 4: Validate Compose syntax (auto-restore backup on failure)
# -----------------------------------------------------------------------------
Write-Step "Step 4/7 — Validating Compose configuration"
& docker compose -f $ComposePath config --quiet
if ($LASTEXITCODE -ne 0) {
    Write-Host "  [ERROR] docker compose config validation failed! Restoring backup from $backupPath..." -ForegroundColor Red
    Copy-Item -LiteralPath $backupPath -Destination $ComposePath -Force
    throw "Compose validation failed (exit code $LASTEXITCODE). Original $ComposePath has been restored."
}
Write-Ok "docker compose config --quiet passed."

# -----------------------------------------------------------------------------
# Step 4b: Ensure SESSION_ENCRYPTION_KEY exists in D:\Jellyserve\.env
# -----------------------------------------------------------------------------
$envFile = Join-Path (Split-Path -Parent $ComposePath) ".env"
$needsSessionKey = $true
$existingEnvText = ""
if (Test-Path -LiteralPath $envFile) {
    $existingEnvText = [System.IO.File]::ReadAllText($envFile, $utf8NoBom)
    if ($existingEnvText -match '(?m)^SESSION_ENCRYPTION_KEY=[0-9a-fA-F]{32,}\s*$') {
        $needsSessionKey = $false
        Write-Ok "SESSION_ENCRYPTION_KEY already configured in $envFile."
    }
}

if ($needsSessionKey) {
    $keyBytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($keyBytes)
    } finally {
        $rng.Dispose()
    }
    $generatedKey = ([System.BitConverter]::ToString($keyBytes) -replace '-', '').ToLowerInvariant()

    if ($existingEnvText -match '(?m)^SESSION_ENCRYPTION_KEY=.*$') {
        $updatedEnv = [System.Text.RegularExpressions.Regex]::Replace(
            $existingEnvText,
            '(?m)^SESSION_ENCRYPTION_KEY=.*$',
            "SESSION_ENCRYPTION_KEY=$generatedKey"
        )
    } else {
        $separator = if ([string]::IsNullOrEmpty($existingEnvText) -or $existingEnvText.EndsWith("`n")) { "" } else { "`n" }
        $updatedEnv = $existingEnvText + $separator + "`n# Auto-generated 32-byte hex key for loc.al per-user Are.na token encryption`nSESSION_ENCRYPTION_KEY=$generatedKey`n"
    }

    [System.IO.File]::WriteAllText($envFile, $updatedEnv, $utf8NoBom)
    Write-Ok "Auto-generated 32-byte SESSION_ENCRYPTION_KEY in $envFile (UTF-8 without BOM)."
}

# -----------------------------------------------------------------------------
# Step 5: Build and start ONLY the loc.al services
# -----------------------------------------------------------------------------
Write-Step "Step 5/7 — Launching arena-db, arena-redis, and arena-local (existing Jellyserve services untouched)"
$composeArgs = @("compose", "-f", $ComposePath, "up", "-d")
if (-not $SkipBuild) {
    $composeArgs += "--build"
}
$composeArgs += @("arena-db", "arena-redis", "arena-local")

& docker @composeArgs
if ($LASTEXITCODE -ne 0) {
    Write-WarnTip "If Docker reported 'port is already allocated' on 3080, run 'net stop winnat; net start winnat' in an Administrator PowerShell and re-run this script."
    throw "docker compose up failed with exit code $LASTEXITCODE."
}
Write-Ok "loc.al containers are up."

# -----------------------------------------------------------------------------
# Step 6: Windows Firewall rule "loc.al 3080" (Inbound TCP 3080, Profile Any)
# -----------------------------------------------------------------------------
Write-Step "Step 6/7 — Checking Windows Firewall rule 'loc.al 3080'"
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if ($isAdmin) {
    $existingRule = Get-NetFirewallRule -DisplayName "loc.al 3080" -ErrorAction SilentlyContinue
    if ($null -eq $existingRule) {
        New-NetFirewallRule `
            -DisplayName "loc.al 3080" `
            -Direction Inbound `
            -Action Allow `
            -Protocol TCP `
            -LocalPort 3080 `
            -Profile Any | Out-Null
        Write-Ok "Created Windows Firewall rule 'loc.al 3080' (Inbound TCP 3080, Profile Any)."
    } else {
        Write-Ok "Windows Firewall rule 'loc.al 3080' already exists."
    }
} else {
    Write-WarnTip "Not running as Administrator — skipped Windows Firewall rule 'loc.al 3080'."
    Write-WarnTip "Run this script once as Administrator if lukes-phone (100.115.99.89) cannot reach http://100.78.162.22:3080."
}

# -----------------------------------------------------------------------------
# Step 7: Verify mounts and Tugtainer protection via PowerShell-safe JSON inspect
# -----------------------------------------------------------------------------
Write-Step "Step 7/7 — Verifying bind mounts and Tugtainer protection labels"
foreach ($svc in @("arena-db", "arena-redis", "arena-local")) {
    $rawInspect = & docker inspect $svc 2>$null
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($rawInspect)) {
        Write-WarnTip "Could not inspect container '$svc'."
        continue
    }

    $container = ($rawInspect | ConvertFrom-Json)[0]
    $protectedLabel = $container.Config.Labels.'dev.quenary.tugtainer.protected'
    $mountSummary = ($container.Mounts | ForEach-Object { "$($_.Source) -> $($_.Destination)" }) -join "; "

    if ($protectedLabel -eq "true") {
        Write-Ok "$svc | protected=true | status=$($container.State.Status) | mounts: $mountSummary"
    } else {
        Write-Host "  [WARN] $svc is missing dev.quenary.tugtainer.protected=true (found: '$protectedLabel')" -ForegroundColor Red
    }
}

Write-Host "`nloc.al Jellyserve deployment complete." -ForegroundColor Green
Write-Host "Smoke-test URLs:" -ForegroundColor White
Write-Host "  - Health:    http://127.0.0.1:3080/api/health"
Write-Host "  - Tailscale: http://100.78.162.22:3080"
Write-Host "  - MagicDNS:  http://media-server.tail315fc7.ts.net:3080"
Write-Host "  - Settings:  http://100.78.162.22:3080/settings"
Write-Host "  - Setup:     http://100.78.162.22:3080/setup"
