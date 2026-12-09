param(
  [Parameter(Mandatory = $true)]
  [string]$BackupFile,
  [string]$EnvironmentFile
)

$scriptPath = Join-Path $PSScriptRoot 'scripts\Verify-ChristoCafeBackup.ps1'
& $scriptPath @PSBoundParameters
if (-not $?) { exit 1 }
