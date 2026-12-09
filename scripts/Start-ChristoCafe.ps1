$ErrorActionPreference = 'Stop'
$launcher = Join-Path (Split-Path -Parent $PSScriptRoot) 'Start-ChristoCafe.ps1'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
  throw "The permanent CHRISTO CAFE launcher was not found: $launcher"
}
& $launcher
exit $LASTEXITCODE
