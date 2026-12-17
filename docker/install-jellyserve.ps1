#Requires -Version 5.1
<#
.SYNOPSIS
    Idempotent, rollback-safe Windows installer for loc.al on Jellyserve.

.DESCRIPTION
    1. Creates D:\Jellyserve\loc.al\{postgres,redis,media} if missing. Only
       clones/requires D:\Jellyserve\loc.al\src when -BuildLocal is passed.
    2. Backs up D:\Jellyserve\docker-compose.yml with a timestamped .bak file.
    3. Injects pull-only loc-al-db, loc-al-redis, and loc-al into services: only
       if not already present, writing UTF-8 without BOM with forward-slash bind mounts.
    4. Validates D:\Jellyserve\docker-compose.yml with `docker compose config --quiet`
       and automatically restores the backup if validation fails.
    5. Ensures SESSION_ENCRYPTION_KEY, LOC_AL_DB_PASSWORD, and LOCAL_API_KEY exist
       in D:\Jellyserve\.env (auto-generating strong random hex secrets if missing).
    6. Pulls ghcr.io/geneyuus/loc.al:latest (zero local build by default; pass
       -BuildLocal to opt into local builds via docker/docker-compose.build.yml)
       and launches ONLY loc-al-db, loc-al-redis, and loc-al so Jellyfin,
       Miniflux, Mealie, Tracearr, and *arr stay untouched.
    7. Waits for http://127.0.0.1:3080/api/health, adds Windows Firewall rule
       "loc.al 3080" when elevated, and verifies Tugtainer protection labels via
       PowerShell 5.1-safe JSON parsing.
#>

[CmdletBinding()]
param(
    [string]$ComposePath = "D:\Jellyserve\docker-compose.yml",
    [string]$BaseDir = "D:\Jellyserve\loc.al",
    [string]$RepoUrl = "https://github.com/GeneYuus/loc.al.git",
    [string]$Branch = "main",
    [switch]$BuildLocal,
    [switch]$SkipBuild,
    [switch]$PullImage,
    [switch]$UseNamedPostgresVolume,
    [int]$HealthTimeoutSec = 120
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

function New-RandomHex {
    param([int]$ByteCount = 32)
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Ensure-EnvSecret {
    param(
        [string]$EnvText,
        [string]$KeyName,
        [string]$LegacyKeyName,
        [int]$ByteCount,
        [string]$CommentLine
    )

    if (-not [string]::IsNullOrEmpty($LegacyKeyName)) {
        if ($EnvText -match "(?m)^${LegacyKeyName}=(?!\s*$|change_me)\S+") {
            if ($EnvText -notmatch "(?m)^${KeyName}=(?!\s*$|change_me)\S+") {
                return @{ Text = $EnvText; Generated = $false; KeptLegacy = $true }
            }
        }
    }

    if ($EnvText -match "(?m)^${KeyName}=(?!\s*$|change_me)\S+") {
        return @{ Text = $EnvText; Generated = $false; KeptLegacy = $false }
    }

    $secretValue = New-RandomHex -ByteCount $ByteCount
    if ($EnvText -match "(?m)^${KeyName}=.*$") {
        $updated = [System.Text.RegularExpressions.Regex]::Replace(
            $EnvText,
            "(?m)^${KeyName}=.*$",
            "${KeyName}=${secretValue}"
        )
    } else {
        $separator = if ([string]::IsNullOrEmpty($EnvText) -or $EnvText.EndsWith("`n")) { "" } else { "`n" }
        $updated = $EnvText + $separator + "`n# $CommentLine`n${KeyName}=${secretValue}`n"
    }

    return @{ Text = $updated; Generated = $true; KeptLegacy = $false }
}

function Get-LocAlServiceSection {
    param([string]$ComposeText)
    $lines = $ComposeText -split "\r?\n"
    $inService = $false
    $captured = New-Object System.Collections.Generic.List[string]
    foreach ($line in $lines) {
        if (-not $inService) {
            if ($line -match '^[ \t]{2}loc-al:\s*$') {
                $inService = $true
                $captured.Add($line)
            }
        } else {
            if ($line -match '^[ \t]{2}[A-Za-z0-9_-]+:\s*$' -or $line -match '^[A-Za-z0-9_-]+:\s*(#.*)?$') {
                break
            }
            $captured.Add($line)
        }
    }
    return ($captured -join "`n")
}

if ($PullImage -and -not $BuildLocal) {
    Write-Ok "GHCR image pull is now the default mode (-PullImage is kept for backward compatibility)."
}

# -----------------------------------------------------------------------------
# Step 1: Create host directories under $BaseDir (source clone only for -BuildLocal)
# -----------------------------------------------------------------------------
Write-Step "Step 1/7 - Ensuring host directories exist under $BaseDir"
$subdirs = if ($BuildLocal) { @("src", "postgres", "redis", "media") } else { @("postgres", "redis", "media") }
foreach ($sub in $subdirs) {
    $targetDir = Join-Path $BaseDir $sub
    if (-not (Test-Path -LiteralPath $targetDir)) {
        New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
        Write-Ok "Created $targetDir"
    } else {
        Write-Ok "Exists  $targetDir"
    }
}

$srcDir = Join-Path $BaseDir "src"
$buildOverride = Join-Path $srcDir "docker\docker-compose.build.yml"
if ($BuildLocal) {
    $srcDockerfile = Join-Path $srcDir "docker\Dockerfile"
    if (-not (Test-Path -LiteralPath $srcDockerfile)) {
        $existingItems = @(Get-ChildItem -LiteralPath $srcDir -Force -ErrorAction SilentlyContinue)
        if ($existingItems.Count -eq 0 -and (Get-Command git -ErrorAction SilentlyContinue)) {
            Write-Ok "Cloning $RepoUrl (branch: $Branch) into $srcDir..."
            & git clone --branch $Branch $RepoUrl $srcDir
            if ($LASTEXITCODE -ne 0) {
                throw "git clone failed with exit code $LASTEXITCODE. Clone $RepoUrl into '$srcDir' manually and re-run."
            }
        }
        if (-not (Test-Path -LiteralPath $srcDockerfile)) {
            throw "Expected repository source at '$srcDir' for -BuildLocal (missing $srcDockerfile). Clone $RepoUrl into '$srcDir' first."
        }
    }
    if (-not (Test-Path -LiteralPath $buildOverride)) {
        throw "Local build override file not found at '$buildOverride'. Pull the latest repository revision into '$srcDir' first."
    }
} else {
    Write-Ok "Pull-only GHCR mode active (no local git checkout or Dockerfile required)."
}

if (-not (Test-Path -LiteralPath $ComposePath)) {
    throw "Jellyserve Compose file not found at '$ComposePath'."
}

# -----------------------------------------------------------------------------
# Step 2: Back up D:\Jellyserve\docker-compose.yml
# -----------------------------------------------------------------------------
Write-Step "Step 2/7 - Backing up $ComposePath"
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backupPath = "$ComposePath.loc_al.$timestamp.bak"
Copy-Item -LiteralPath $ComposePath -Destination $backupPath -Force
Write-Ok "Backup saved to $backupPath"

# -----------------------------------------------------------------------------
# Step 3: Idempotently inject pull-only loc-al-db, loc-al-redis, and loc-al
# -----------------------------------------------------------------------------
Write-Step "Step 3/7 - Checking and injecting loc.al services into $ComposePath"

$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$originalContent = [System.IO.File]::ReadAllText($ComposePath, $utf8NoBom)

$hasDb = $originalContent -match '(?m)^[ \t]{2}loc-al-db:\s*$'
$hasRedis = $originalContent -match '(?m)^[ \t]{2}loc-al-redis:\s*$'
$hasApp = $originalContent -match '(?m)^[ \t]{2}loc-al:\s*$'

if ($hasDb -and $hasRedis -and $hasApp) {
    Write-Ok "All three loc.al services (loc-al-db, loc-al-redis, loc-al) are already present; skipping injection."
    $existingLocAl = Get-LocAlServiceSection -ComposeText $originalContent
    if ($existingLocAl -match '(?m)^[ \t]{4}build:\s*$' -or $existingLocAl -match 'loc\.al:latest') {
        Write-WarnTip "Existing loc-al service in $ComposePath still contains a legacy 'build:' block or 'loc.al:latest' image default."
        Write-WarnTip "Remove the 'build:' block under loc-al: and set image: `"`${LOC_AL_IMAGE:-ghcr.io/geneyuus/loc.al:latest}`" for zero-build GHCR pulls."
    }
} elseif ($hasDb -or $hasRedis -or $hasApp) {
    throw "Partial loc.al services detected in $ComposePath (loc-al-db=$hasDb, loc-al-redis=$hasRedis, loc-al=$hasApp). Please reconcile manually against docker/docker-compose.snippet.yml before re-running."
} else {
    $forwardBase = ($BaseDir -replace '\\', '/').TrimEnd('/')
    $postgresVolumeMount = if ($UseNamedPostgresVolume) {
        "loc_al_postgres:/var/lib/postgresql/data"
    } else {
        "$forwardBase/postgres:/var/lib/postgresql/data"
    }

    $servicesBlock = @"
  loc-al-db:
    image: postgres:17-alpine
    container_name: loc-al-db
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    environment:
      POSTGRES_USER: loc_al
      POSTGRES_PASSWORD: `${LOC_AL_DB_PASSWORD:-`${ARENA_DB_PASSWORD:-change_me_strong_password}}
      POSTGRES_DB: loc_al
      TZ: America/New_York
    volumes:
      - $postgresVolumeMount
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U loc_al -d loc_al"]
      interval: 10s
      timeout: 5s
      retries: 5

  loc-al-redis:
    image: redis:7-alpine
    container_name: loc-al-redis
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - $forwardBase/redis:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  loc-al:
    image: "`${LOC_AL_IMAGE:-ghcr.io/geneyuus/loc.al:latest}"
    container_name: loc-al
    restart: unless-stopped
    labels:
      dev.quenary.tugtainer.protected: "true"
    depends_on:
      loc-al-db:
        condition: service_healthy
      loc-al-redis:
        condition: service_healthy
    ports:
      - "0.0.0.0:3080:3080"
    deploy:
      resources:
        reservations:
          memory: 512M
        limits:
          memory: "`${LOC_AL_MEMORY_LIMIT:-4G}"
    environment:
      NODE_ENV: production
      NODE_OPTIONS: "`${LOC_AL_NODE_OPTIONS:---max-old-space-size=2048}"
      PORT: "3080"
      HOSTNAME: "0.0.0.0"
      TZ: America/New_York
      BASE_URL: "http://100.78.162.22:3080"
      DATABASE_URL: "postgresql://loc_al:`${LOC_AL_DB_PASSWORD:-`${ARENA_DB_PASSWORD:-change_me_strong_password}}@loc-al-db:5432/loc_al"
      REDIS_URL: "redis://loc-al-redis:6379"
      MEDIA_ROOT: "/data/media"
      ARENA_ACCESS_TOKEN: "`${ARENA_ACCESS_TOKEN:-}"
      ARENA_USER_AGENT: "`${ARENA_USER_AGENT:-loc.al/1.0 (+http://100.78.162.22:3080)}"
      LOCAL_API_KEY: "`${LOCAL_API_KEY:-`${LOCAL_NA_API_KEY:-change_me_clipper_key}}"
      SESSION_ENCRYPTION_KEY: "`${SESSION_ENCRYPTION_KEY:-}"
      ALLOW_PUBLIC_REGISTRATION: "`${ALLOW_PUBLIC_REGISTRATION:-true}"
      ARENA_OAUTH_CLIENT_ID: "`${ARENA_OAUTH_CLIENT_ID:-}"
      ARENA_OAUTH_CLIENT_SECRET: "`${ARENA_OAUTH_CLIENT_SECRET:-}"
      DISCOVERY_CACHE_MAX_GB: "`${DISCOVERY_CACHE_MAX_GB:-10}"
      MINIFLUX_URL: "`${MINIFLUX_URL:-http://miniflux:8080}"
      MINIFLUX_API_KEY: "`${MINIFLUX_API_KEY:-}"
    volumes:
      - $forwardBase/media:/data/media
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:3080/api/health >/dev/null || exit 1"]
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
    if ($UseNamedPostgresVolume -and $updatedContent -notmatch '(?m)^[ \t]{2}loc_al_postgres:\s*$') {
        if ($updatedContent -match '(?m)^volumes:\s*(#.*)?$') {
            $updatedContent = [System.Text.RegularExpressions.Regex]::Replace(
                $updatedContent,
                '(?m)^(volumes:\s*(?:#.*)?)$',
                "`$1`n  loc_al_postgres:",
                1
            )
        } else {
            $updatedContent = $updatedContent.TrimEnd() + "`n`nvolumes:`n  loc_al_postgres:`n"
        }
    }

    [System.IO.File]::WriteAllText($ComposePath, $updatedContent, $utf8NoBom)
    if ($UseNamedPostgresVolume) {
        Write-Ok "Injected pull-only loc-al-db (named volume loc_al_postgres), loc-al-redis, and loc-al (UTF-8 without BOM)."
    } else {
        Write-Ok "Injected pull-only loc-al-db, loc-al-redis, and loc-al (UTF-8 without BOM)."
    }
}

# -----------------------------------------------------------------------------
# Step 4: Validate Compose syntax (auto-restore backup on failure)
# -----------------------------------------------------------------------------
Write-Step "Step 4/7 - Validating Compose configuration & .env secrets"
if ($BuildLocal) {
    & docker compose -f $ComposePath -f $buildOverride config --quiet
} else {
    & docker compose -f $ComposePath config --quiet
}
if ($LASTEXITCODE -ne 0) {
    Write-Host "  [ERROR] docker compose config validation failed! Restoring backup from $backupPath..." -ForegroundColor Red
    Copy-Item -LiteralPath $backupPath -Destination $ComposePath -Force
    throw "Compose validation failed (exit code $LASTEXITCODE). Original $ComposePath has been restored."
}
Write-Ok "docker compose config --quiet passed."

# Ensure required secrets exist in D:\Jellyserve\.env without printing secret values
$envFile = Join-Path (Split-Path -Parent $ComposePath) ".env"
$envText = if (Test-Path -LiteralPath $envFile) {
    [System.IO.File]::ReadAllText($envFile, $utf8NoBom)
} else {
    ""
}
$envModified = $false

if (-not $BuildLocal -and $envText -match '(?m)^LOC_AL_IMAGE=["'']?loc\.al:latest["'']?\s*$') {
    Write-WarnTip "$envFile pins LOC_AL_IMAGE=loc.al:latest. Change it to LOC_AL_IMAGE=ghcr.io/geneyuus/loc.al:latest (or remove the line) for zero-build GHCR pulls."
}

$dbRes = Ensure-EnvSecret -EnvText $envText -KeyName "LOC_AL_DB_PASSWORD" -LegacyKeyName "ARENA_DB_PASSWORD" -ByteCount 24 -CommentLine "Auto-generated PostgreSQL 17 password for loc.al"
$envText = $dbRes.Text
if ($dbRes.Generated) { $envModified = $true; Write-Ok "Auto-generated LOC_AL_DB_PASSWORD in $envFile." }
elseif ($dbRes.KeptLegacy) { Write-Ok "Using existing ARENA_DB_PASSWORD from $envFile." }
else { Write-Ok "LOC_AL_DB_PASSWORD already configured in $envFile." }

$apiRes = Ensure-EnvSecret -EnvText $envText -KeyName "LOCAL_API_KEY" -LegacyKeyName "LOCAL_NA_API_KEY" -ByteCount 24 -CommentLine "Auto-generated X-Local-Api-Key secret for loc.al Web Clipper"
$envText = $apiRes.Text
if ($apiRes.Generated) { $envModified = $true; Write-Ok "Auto-generated LOCAL_API_KEY in $envFile." }
elseif ($apiRes.KeptLegacy) { Write-Ok "Using existing LOCAL_NA_API_KEY from $envFile." }
else { Write-Ok "LOCAL_API_KEY already configured in $envFile." }

$sessRes = Ensure-EnvSecret -EnvText $envText -KeyName "SESSION_ENCRYPTION_KEY" -LegacyKeyName "" -ByteCount 32 -CommentLine "Auto-generated 32-byte hex key for loc.al per-user Are.na token encryption"
$envText = $sessRes.Text
if ($sessRes.Generated) { $envModified = $true; Write-Ok "Auto-generated 32-byte SESSION_ENCRYPTION_KEY in $envFile." }
else { Write-Ok "SESSION_ENCRYPTION_KEY already configured in $envFile." }

if ($envModified) {
    [System.IO.File]::WriteAllText($envFile, $envText, $utf8NoBom)
    Write-Ok "Saved updated secrets to $envFile (UTF-8 without BOM)."
}

# -----------------------------------------------------------------------------
# Step 5: Pull GHCR image (default) or build locally (-BuildLocal) & launch
# -----------------------------------------------------------------------------
Write-Step "Step 5/7 - Launching loc-al-db, loc-al-redis, and loc-al (existing Jellyserve services untouched)"
if (-not $BuildLocal) {
    & docker compose -f $ComposePath pull loc-al
    if ($LASTEXITCODE -ne 0) {
        Write-WarnTip "If GHCR returned unauthorized/denied, set the ghcr.io/geneyuus/loc.al package visibility to Public on GitHub or run 'docker login ghcr.io' on this host."
        throw "docker compose pull loc-al failed with exit code $LASTEXITCODE."
    }
    $composeArgs = @("compose", "-f", $ComposePath, "up", "-d", "--no-build", "loc-al-db", "loc-al-redis", "loc-al")
} else {
    $composeArgs = @("compose", "-f", $ComposePath, "-f", $buildOverride, "up", "-d")
    if (-not $SkipBuild) {
        $composeArgs += "--build"
    }
    $composeArgs += @("loc-al-db", "loc-al-redis", "loc-al")
}

& docker @composeArgs
if ($LASTEXITCODE -ne 0) {
    Write-WarnTip "If Docker reported 'port is already allocated' on 3080, run 'net stop winnat; net start winnat' in an Administrator PowerShell and re-run this script."
    throw "docker compose up failed with exit code $LASTEXITCODE."
}
Write-Ok "loc.al containers are up."

# Wait for /api/health
Write-Ok "Waiting for http://127.0.0.1:3080/api/health (timeout ${HealthTimeoutSec}s)..."
$deadline = (Get-Date).AddSeconds($HealthTimeoutSec)
$healthy = $false
while ((Get-Date) -lt $deadline) {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:3080/api/health" -UseBasicParsing -TimeoutSec 5
        if ($resp.StatusCode -eq 200) {
            $healthy = $true
            break
        }
    } catch {
        Start-Sleep -Seconds 3
    }
}
if ($healthy) {
    Write-Ok "Health check passed (HTTP 200)."
} else {
    Write-WarnTip "Health endpoint did not return 200 within ${HealthTimeoutSec}s. Check logs with: docker logs --tail 50 loc-al"
}

# -----------------------------------------------------------------------------
# Step 6: Windows Firewall rule "loc.al 3080" (Inbound TCP 3080, Profile Any)
# -----------------------------------------------------------------------------
Write-Step "Step 6/7 - Checking Windows Firewall rule 'loc.al 3080'"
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
    Write-WarnTip "Not running as Administrator - skipped Windows Firewall rule 'loc.al 3080'."
    Write-WarnTip "Run this script once as Administrator if lukes-phone (100.115.99.89) cannot reach http://100.78.162.22:3080."
}

# -----------------------------------------------------------------------------
# Step 7: Verify mounts and Tugtainer protection via PowerShell-safe JSON inspect
# -----------------------------------------------------------------------------
Write-Step "Step 7/7 - Verifying bind mounts and Tugtainer protection labels"
foreach ($svc in @("loc-al-db", "loc-al-redis", "loc-al")) {
    $rawInspect = & docker inspect $svc 2>$null
    $inspectJson = ($rawInspect -join "`n").Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($inspectJson)) {
        Write-WarnTip "Could not inspect container '$svc'."
        continue
    }

    $container = ($inspectJson | ConvertFrom-Json)[0]
    $protectedLabel = if ($null -ne $container.Config.Labels -and $container.Config.Labels.PSObject.Properties['dev.quenary.tugtainer.protected']) {
        $container.Config.Labels.'dev.quenary.tugtainer.protected'
    } else {
        ""
    }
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
Write-Host "`nTo pull future GHCR releases (zero local build):" -ForegroundColor White
Write-Host "  docker compose -f `"$ComposePath`" up -d --pull always --no-build --force-recreate --no-deps loc-al" -ForegroundColor Gray
