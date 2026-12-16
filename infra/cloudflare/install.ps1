$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $RepoRoot
try {
  if (-not (Test-Path 'node_modules')) {
    Write-Host 'Installing npm dependencies...'
    npm ci
  }
  node infra/cloudflare/scripts/install-cloudflare.mjs @args
} finally {
  Pop-Location
}
