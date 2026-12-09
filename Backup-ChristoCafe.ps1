param(
  [string]$OutputDirectory = 'C:\CHRISTO-CAFE-Backups',
  [ValidateSet('MANUAL', 'SHIFT_OPEN', 'SHIFT_CLOSE', 'DAILY')]
  [string]$Reason = 'MANUAL',
  [string]$ShiftId,
  [string]$EnvironmentFile
)

$scriptPath = Join-Path $PSScriptRoot 'scripts\Backup-ChristoCafe.ps1'
& $scriptPath @PSBoundParameters
if (-not $?) { exit 1 }
