$ErrorActionPreference = "Stop"
$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RootDir
& node tools/provision/index.mjs -- @args
exit $LASTEXITCODE
