#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ComposePath = "D:\Jellyserve\docker-compose.yml",
    [string]$BaseDir = "D:\Jellyserve\loc.al",
    [string]$Branch = "main",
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
$activeSha = ""

if ($PullImage) {
    Write-Info "Validating Compose configuration"
    & docker compose -f $ComposePath config --quiet
    if ($LASTEXITCODE -ne 0) { throw "docker compose config failed ($LASTEXITCODE)." }
    Write-Pass "Compose YAML valid."

    Write-Info "Pulling latest GHCR image for loc-al"
    & docker compose -f $ComposePath pull loc-al
    if ($LASTEXITCODE -ne 0) {
        throw "docker compose pull loc-al failed. Confirm LOC_AL_IMAGE is set (e.g. ghcr.io/geneyuus/loc.al:latest) in D:\Jellyserve\.env."
    }

    Write-Info "Recreating only loc-al (loc-al-db, loc-al-redis, and Jellyserve stay up)"
    & docker compose -f $ComposePath up -d --pull always --force-recreate --no-deps loc-al
    if ($LASTEXITCODE -ne 0) { throw "docker compose up failed ($LASTEXITCODE)." }
    Write-Pass "Container loc-al updated from registry image."
} else {
    if (-not (Test-Path -LiteralPath (Join-Path $srcDir ".git"))) {
        throw "Git checkout not found at $srcDir. Clone the repo there or use -PullImage."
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
        Write-Info "Skipping git pull (-SkipPull); building from $beforeSha"
    }

    $activeSha = (& git -C $srcDir rev-parse --short HEAD).Trim()
    if ($beforeSha -ne $activeSha) {
        Write-Pass "Revision: $beforeSha -> $activeSha"
    } else {
        Write-Pass "Revision: $activeSha"
    }

    Write-Info "Validating Compose configuration"
    & docker compose -f $ComposePath config --quiet
    if ($LASTEXITCODE -ne 0) { throw "docker compose config failed ($LASTEXITCODE)." }
    Write-Pass "Compose YAML valid."

    Write-Info "Rebuilding and restarting only loc-al (loc-al-db, loc-al-redis, and Jellyserve untouched)"
    if ($NoCache) {
        & docker compose -f $ComposePath build --no-cache loc-al
        if ($LASTEXITCODE -ne 0) { throw "docker compose build failed ($LASTEXITCODE)." }
        & docker compose -f $ComposePath up -d --no-deps loc-al
    } else {
        & docker compose -f $ComposePath up -d --build --no-deps loc-al
    }
    if ($LASTEXITCODE -ne 0) {
        Write-Note "If Windows reports port 3080 allocated, run 'net stop winnat; net start winnat' as Administrator."
        throw "docker compose up failed ($LASTEXITCODE)."
    }
    Write-Pass "Container loc-al rebuilt and restarted."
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

$raw = & docker inspect loc-al 2>$null
$inspectJson = ($raw -join "`n").Trim()
if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($inspectJson)) {
    $info = ($inspectJson | ConvertFrom-Json)[0]
    $prot = $info.Config.Labels.'dev.quenary.tugtainer.protected'
    if ($prot -eq "true") {
        Write-Pass "loc-al | status=$($info.State.Status) | tugtainer.protected=true"
    } else {
        Write-Host "  [WARN] loc-al missing dev.quenary.tugtainer.protected=true" -ForegroundColor Red
    }
}

Write-Host "`nloc.al update complete." -ForegroundColor Green
if ($activeSha) { Write-Host "  Commit:    $activeSha" }
Write-Host "  Health:    http://127.0.0.1:3080/api/health"
Write-Host "  Tailscale: http://100.78.162.22:3080"
Write-Host "  MagicDNS:  http://media-server.tail315fc7.ts.net:3080"
