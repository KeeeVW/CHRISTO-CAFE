<#
.SYNOPSIS
  Creates the CHRISTO CAFE shortcuts for the Windows user who runs it:
    Desktop  "CHRISTO CAFE"       starts the local servers (if needed) and opens the system
    Desktop  "Stop CHRISTO CAFE"  stops the local servers (the database is not touched)
    Startup  "CHRISTO CAFE"       opens the system automatically when this user signs in to Windows

.PARAMETER NoStartup
  Do not create (and remove, if present) the Windows Startup shortcut.
#>
param([switch]$NoStartup)

$ErrorActionPreference = 'Stop'
$installRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$startScript = Join-Path $PSScriptRoot 'Start-ChristoCafe-Standalone.ps1'
$stopScript = Join-Path $PSScriptRoot 'Stop-ChristoCafe-Standalone.ps1'
foreach ($script in $startScript, $stopScript) {
  if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw "The application launcher was not found: $script" }
}

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$icons = Join-Path $env:SystemRoot 'System32\shell32.dll'
$shell = New-Object -ComObject WScript.Shell

function New-Shortcut([string]$Path, [string]$Arguments, [string]$Description, [int]$Icon, [int]$WindowStyle) {
  $shortcut = $shell.CreateShortcut($Path)
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = $Arguments
  $shortcut.WorkingDirectory = $installRoot
  $shortcut.Description = $Description
  $shortcut.IconLocation = "$icons, $Icon"
  $shortcut.WindowStyle = $WindowStyle  # 1 normal, 7 minimized
  $shortcut.Save()
  Write-Host "Created $Path"
}

$startArguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startScript`""
$desktop = [Environment]::GetFolderPath('Desktop')
New-Shortcut (Join-Path $desktop 'CHRISTO CAFE.lnk') $startArguments 'Open CHRISTO CAFE' 220 7
New-Shortcut (Join-Path $desktop 'Stop CHRISTO CAFE.lnk') `
  "-NoProfile -ExecutionPolicy Bypass -File `"$stopScript`"" `
  'Stop the CHRISTO CAFE servers (the database and its data are not touched)' 27 1

$startup = [Environment]::GetFolderPath('Startup')
$startupShortcut = Join-Path $startup 'CHRISTO CAFE.lnk'
if ($NoStartup) {
  if (Test-Path -LiteralPath $startupShortcut) {
    Remove-Item -LiteralPath $startupShortcut -Force
    Write-Host "Removed $startupShortcut"
  }
} else {
  New-Shortcut $startupShortcut $startArguments 'Open CHRISTO CAFE when Windows starts' 220 7
}
