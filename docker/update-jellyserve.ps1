#Requires -Version 5.1
<#
.SYNOPSIS
    Zero-build GHCR updater for loc.al on Windows Jellyserve (with opt-in -BuildLocal).

.DESCRIPTION
    Default mode pulls the latest prebuilt ghcr.io/geneyuus/loc.al:latest image
    and recreates ONLY the loc-al container with --no-build, requiring no local
    git checkout. Pass -BuildLocal to pull git commits and compile locally via
    docker/docker-compose.build.yml.
#>

[CmdletBinding()]
param(
    [string]$ComposePath = "D:\Jellyserve\docker-compose.yml",
    [string]$BaseDir = "D:\Jellyserve\loc.al",
    [string]$Branch = "main",
    [switch]$BuildLocal,
    [switch]$SkipPull,
    [switch]$PullImage,
    [switch]$NoCache,
    [int]$HealthTimeoutSec = 120
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-Info([string]$Text) { Write-Host "`n[loc.al] $Text" -ForegroundColor Cyan }
function Write-Pass([string]$Text) { Write-Host "  [OK] $Text" -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host "  [TIP] $Text" -ForegroundColor Yellow }

if (-not (Test-Path -LiteralPath $ComposePath)) {
    throw "Compose file not found: $ComposePath"
}

$srcDir = Join-Path $BaseDir "src"
$buildOverride = Join-Path $srcDir "docker\docker-compose.build.yml"
$activeSha = ""

if ($PullImage -and -not $BuildLocal) {
    Write-Pass "GHCR image pull is now the default mode (-PullImage is kept for backward compatibility)."
}

if (-not $BuildLocal) {
    Write-Info "Validating Compose configuration"
    & docker compose -f $ComposePath config --quiet
    if ($LASTEXITCODE -ne 0) { throw "docker compose config failed ($LASTEXITCODE)." }
    Write-Pass "Compose YAML valid."

    $envFile = Join-Path (Split-Path -Parent $ComposePath) ".env"
    if (Test-Path -LiteralPath $envFile) {
        $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
        $envText = [System.IO.File]::ReadAllText($envFile, $utf8NoBom)
        if ($envText -match '(?m)^LOC_AL_IMAGE=["'']?loc\.al:latest["'']?\s*$') {
            Write-Note "$envFile pins LOC_AL_IMAGE=loc.al:latest. Update it to LOC_AL_IMAGE=ghcr.io/geneyuus/loc.al:latest (or remove the line) for GHCR pulls."
        }
    }

    Write-Info "Pulling latest GHCR image and recreating only loc-al (loc-al-db, loc-al-redis, and Jellyserve stay up)"
    & docker compose -f $ComposePath up -d --pull always --no-build --force-recreate --no-deps loc-al
    if ($LASTEXITCODE -ne 0) {
        Write-Note "If GHCR returned unauthorized/denied, confirm ghcr.io/geneyuus/loc.al is Public or run 'docker login ghcr.io'."
        Write-Note "If Windows reports port 3080 allocated, run 'net stop winnat; net start winnat' as Administrator."
        throw "docker compose up --pull always --no-build failed ($LASTEXITCODE)."
    }
    Write-Pass "Container loc-al updated from GHCR registry image (zero local build)."
} else {
    if (-not (Test-Path -LiteralPath (Join-Path $srcDir ".git"))) {
        throw "Git checkout not found at $srcDir. Clone the repo there or omit -BuildLocal to pull from GHCR."
    }
    if (-not (Test-Path -LiteralPath $buildOverride)) {
        throw "Local build override not found at $buildOverride."
    }

    $beforeSha = (& git -C $srcDir rev-parse --short HEAD).Trim()

    if (-not $SkipPull) {
        Write-Info "Fetching origin/$Branch in $srcDir"
        $status = & git -C $srcDir status --porcelain
        if (-not [string]::IsNullOrWhiteSpace(($status -join ""))) {
            throw "Uncommitted changes detected in $srcDir. Commit/stash them or pass -SkipPull."
        }

        & git -C $srcDir fetch origin $Branch
        if ($LASTEXITCODE -ne 0) { throw "git fetch failed ($LASTEXITCODE)." }

        $incoming = @(& git -C $srcDir log --oneline "HEAD..origin/$Branch")
        if ($incoming.Count -eq 0) {
            Write-Pass "Already up to date at $beforeSha."
        } else {
            Write-Pass "Incoming commits ($($incoming.Count)):"
            foreach ($line in $incoming) { Write-Host "    $line" -ForegroundColor Gray }
            & git -C $srcDir pull --ff-only origin $Branch
            if ($LASTEXITCODE -ne 0) { throw "git pull --ff-only failed ($LASTEXITCODE)." }
        }
    } else {
        Write-Info "Skipping git pull (-SkipPull); building locally from $beforeSha"
    }

    $activeSha = (& git -C $srcDir rev-parse --short HEAD).Trim()
    if ($beforeSha -ne $activeSha) {
        Write-Pass "Revision: $beforeSha -> $activeSha"
    } else {
        Write-Pass "Revision: $activeSha"
    }

    Write-Info "Validating Compose configuration with local build override"
    & docker compose -f $ComposePath -f $buildOverride config --quiet
    if ($LASTEXITCODE -ne 0) { throw "docker compose config failed ($LASTEXITCODE)." }
    Write-Pass "Compose YAML valid."

    Write-Info "Rebuilding locally and restarting only loc-al (loc-al-db, loc-al-redis, and Jellyserve untouched)"
    if ($NoCache) {
        & docker compose -f $ComposePath -f $buildOverride build --no-cache loc-al
        if ($LASTEXITCODE -ne 0) { throw "docker compose build failed ($LASTEXITCODE)." }
        & docker compose -f $ComposePath -f $buildOverride up -d --no-deps loc-al
    } else {
        & docker compose -f $ComposePath -f $buildOverride up -d --build --no-deps loc-al
    }
    if ($LASTEXITCODE -ne 0) {
        Write-Note "If Windows reports port 3080 allocated, run 'net stop winnat; net start winnat' as Administrator."
        throw "docker compose up failed ($LASTEXITCODE)."
    }
    Write-Pass "Container loc-al rebuilt locally and restarted."
}

Write-Info "Waiting for http://127.0.0.1:3080/api/health (timeout ${HealthTimeoutSec}s)"
$deadline = (Get-Date).AddSeconds($HealthTimeoutSec)
$ready = $false
while ((Get-Date) -lt $deadline) {
    try {
        $res = Invoke-WebRequest -Uri "http://127.0.0.1:3080/api/health" -UseBasicParsing -TimeoutSec 5
        if ($res.StatusCode -eq 200) {
            $ready = $true
            break
        }
    } catch {
        Start-Sleep -Seconds 3
    }
}

if (-not $ready) {
    Write-Host "`n  [ERROR] Timed out waiting for /api/health. Last 40 log lines:" -ForegroundColor Red
    & docker logs --tail 40 loc-al
    throw "Health check failed."
}
Write-Pass "Health check passed (HTTP 200)."

$deployedImage = ""
$ociRevision = ""
$raw = & docker inspect loc-al 2>$null
$inspectJson = ($raw -join "`n").Trim()
if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($inspectJson)) {
    $info = ($inspectJson | ConvertFrom-Json)[0]
    $deployedImage = if ($null -ne $info.Config -and $info.Config.PSObject.Properties['Image']) { $info.Config.Image } else { "" }
    $prot = if ($null -ne $info.Config.Labels -and $info.Config.Labels.PSObject.Properties['dev.quenary.tugtainer.protected']) {
        $info.Config.Labels.'dev.quenary.tugtainer.protected'
    } else {
        ""
    }
    $ociRevision = if ($null -ne $info.Config.Labels -and $info.Config.Labels.PSObject.Properties['org.opencontainers.image.revision']) {
        $info.Config.Labels.'org.opencontainers.image.revision'
    } else {
        ""
    }
    if ($prot -eq "true") {
        Write-Pass "loc-al | status=$($info.State.Status) | tugtainer.protected=true"
    } else {
        Write-Host "  [WARN] loc-al missing dev.quenary.tugtainer.protected=true" -ForegroundColor Red
    }
}

Write-Host "`nloc.al update complete." -ForegroundColor Green
if ($deployedImage) { Write-Host "  Image:     $deployedImage" }
if ($ociRevision) { Write-Host "  Revision:  $ociRevision" }
elseif ($activeSha) { Write-Host "  Commit:    $activeSha" }
Write-Host "  Health:    http://127.0.0.1:3080/api/health"
Write-Host "  Tailscale: http://100.78.162.22:3080"
Write-Host "  MagicDNS:  http://media-server.tail315fc7.ts.net:3080"
