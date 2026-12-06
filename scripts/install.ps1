<#
.SYNOPSIS
    SubFlow Cross-Platform Windows Installer (scripts/install.ps1)
.DESCRIPTION
    Checks/installs prerequisites (Node.js >= 22, Git), builds workspaces,
    runs SQLite migrations, invokes configuration onboarding, and runs doctor checks.
#>

param(
    [switch]$Help,
    [switch]$DryRun,
    [switch]$NonInteractive,
    [switch]$Upgrade,
    [switch]$Uninstall,
    [switch]$Doctor,
    [switch]$NoTelemetry,
    [string]$EnvFile = ""
)

$ErrorActionPreference = "Stop"
$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RootDir

if ([string]::IsNullOrWhiteSpace($EnvFile)) {
    $EnvFile = Join-Path $RootDir ".env"
}

if ($Help) {
    Write-Host @"
SubFlow Windows Installer

Usage:
  .\scripts\install.ps1 [options]

Options:
  -EnvFile <path>   Path to .env file (default: .\.env)
  -DryRun           Simulate all actions without modifying system or files
  -NonInteractive   Skip interactive prompts and prepare Web Setup Mode if unconfigured
  -Upgrade          Rebuild bundles and apply database migrations
  -Uninstall        Remove local build artifacts (preserves database and .env)
  -Doctor           Run diagnostics only
  -Help             Show this help message
"@
    exit 0
}

function Invoke-Step([string]$Label, [scriptblock]$Block) {
    Write-Host "[subflow-install] $Label" -ForegroundColor Cyan
    if ($DryRun) {
        Write-Host "[dry-run] Skipped execution: $Label" -ForegroundColor Yellow
    } else {
        & $Block
    }
}

if ($Doctor) {
    if ($DryRun) {
        node tools/doctor/index.mjs -- --dry-run --target-env "$EnvFile"
    } else {
        node tools/doctor/index.mjs -- --target-env "$EnvFile"
    }
    exit $LASTEXITCODE
}

if ($Uninstall) {
    Invoke-Step "Removing workspace dist build outputs (preserving data/ and .env)" {
        foreach ($d in @("packages/server/dist", "packages/web-miniapp/dist", "packages/web-admin/dist")) {
            if (Test-Path $d) { Remove-Item -Recurse -Force $d }
        }
    }
    Write-Host "[subflow-install] Uninstall cleanup complete." -ForegroundColor Green
    exit 0
}

Write-Host "[subflow-install] Pre-flight Manual Prerequisites (see docs/INSTALL.md):" -ForegroundColor Cyan
Write-Host "  1. Create Telegram Bot via @BotFather (https://t.me/BotFather)"
Write-Host "  2. Have Cloudflare domain ready if deploying behind HTTPS / Mini App"

# Check Node.js >= 22
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        if ($NonInteractive) {
            Invoke-Step "Installing OpenJS.NodeJS.LTS via winget" {
                winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
            }
        } else {
            $ans = Read-Host "Node.js >= 22 not found. Install OpenJS.NodeJS.LTS via winget? [y/N]"
            if ($ans -match '^(y|yes)$') {
                Invoke-Step "Installing Node.js LTS via winget" {
                    winget install --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
                }
            } else {
                Write-Error "Node.js >= 22 is required."
                exit 1
            }
        }
    } else {
        Write-Error "Node.js >= 22 is required. Install from https://nodejs.org/"
        exit 1
    }
}

$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 22) {
    Write-Error "Node.js >= 22 is required; found $(node -v)"
    exit 1
}
Write-Host "[subflow-install] Node.js $(node -v) OK" -ForegroundColor Green

Invoke-Step "Installing npm dependencies (npm ci)" {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
}

Invoke-Step "Building server and frontend bundles (npm run build)" {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
}

if (-not $Upgrade) {
    if ($NonInteractive) {
        if ($DryRun) {
            node tools/configure/index.mjs -- --dry-run --non-interactive --mode local --target-env "$EnvFile"
        } elseif (-not (Test-Path $EnvFile)) {
            node tools/configure/index.mjs -- --non-interactive --defer-web --mode local --target-env "$EnvFile"
        }
    } else {
        if ($DryRun) {
            node tools/configure/index.mjs -- --dry-run --mode local --target-env "$EnvFile"
        } else {
            node tools/configure/index.mjs -- --mode local --target-env "$EnvFile"
        }
    }
}

Invoke-Step "Applying Drizzle SQLite migrations" {
    $env:ENV_FILE = $EnvFile
    node packages/server/dist/db/migrate.js
    if ($LASTEXITCODE -ne 0) { throw "Database migration failed" }
}

Write-Host "[subflow-install] Running diagnostics..." -ForegroundColor Cyan
if ($DryRun) {
    node tools/doctor/index.mjs -- --dry-run --target-env "$EnvFile"
} else {
    node tools/doctor/index.mjs -- --target-env "$EnvFile"
}

$TelemetryUrl = $env:SUBFLOW_TELEMETRY_URL
if (-not $NoTelemetry -and $env:SUBFLOW_NO_TELEMETRY -ne '1' -and -not $Upgrade -and -not $Uninstall -and -not $Doctor -and -not [string]::IsNullOrWhiteSpace($TelemetryUrl)) {
    if ($DryRun) {
        Write-Host "[dry-run] Would send anonymous install hit to $($TelemetryUrl.TrimEnd('/'))/hit"
    } else {
        try {
            Invoke-RestMethod -Method Post -Uri "$($TelemetryUrl.TrimEnd('/'))/hit" -ContentType "application/json" -Body '{"os":"Windows"}' -TimeoutSec 2 | Out-Null
        } catch {
            # Best-effort optional telemetry never fails installation
        }
    }
}

Write-Host "[subflow-install] Ready! Start server with: npm start (or npm run setup for /setup UI)" -ForegroundColor Green
exit 0
