<#
.SYNOPSIS
  Creates the Desktop shortcuts "CHRISTO CAFE" (start and open) and
  "Stop CHRISTO CAFE" for the source-tree installation in this folder.
#>
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$icon = Join-Path $env:SystemRoot 'System32\shell32.dll'
$shell = New-Object -ComObject WScript.Shell

foreach ($definition in @(
  @{ Name = 'CHRISTO CAFE'; Script = 'Start-ChristoCafe.ps1'; Description = 'Start CHRISTO CAFE and open it in the browser'; Icon = 220 },
  @{ Name = 'Stop CHRISTO CAFE'; Script = 'Stop-ChristoCafe.ps1'; Description = 'Stop the CHRISTO CAFE servers (data and PostgreSQL are not touched)'; Icon = 27 }
)) {
  $scriptPath = Join-Path $projectRoot $definition.Script
  if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) { throw "Required script does not exist: $scriptPath" }
  $linkPath = Join-Path $desktop "$($definition.Name).lnk"
  $shortcut = $shell.CreateShortcut($linkPath)
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""
  $shortcut.WorkingDirectory = $projectRoot
  $shortcut.Description = $definition.Description
  $shortcut.IconLocation = "$icon, $($definition.Icon)"
  $shortcut.WindowStyle = 1  # normal window: shows progress, closes by itself when done
  $shortcut.Save()
  Write-Host "Created $linkPath"
}
