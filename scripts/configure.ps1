$ErrorActionPreference = "Stop"
$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RootDir
& node tools/configure/index.mjs -- @args
exit $LASTEXITCODE
