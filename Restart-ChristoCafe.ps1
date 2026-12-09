<#
.SYNOPSIS
  Safely restarts CHRISTO CAFE: stops its own servers, then starts them again.
#>
param(
  [switch]$NoBrowser,
  [switch]$NoUi
)

& (Join-Path $PSScriptRoot 'Stop-ChristoCafe.ps1') -NoUi:$NoUi
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& (Join-Path $PSScriptRoot 'Start-ChristoCafe.ps1') -NoBrowser:$NoBrowser -NoUi:$NoUi
exit $LASTEXITCODE
