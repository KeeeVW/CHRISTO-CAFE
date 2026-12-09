$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $powershell -PathType Leaf)) {
  $powershell = (Get-Command pwsh.exe -ErrorAction Stop).Source
}
$icon = Join-Path $env:SystemRoot 'System32\shell32.dll'
$shell = New-Object -ComObject WScript.Shell

foreach ($shortcutName in @(
  @{ Name = 'CHRISTO CAFE'; Script = (Join-Path $projectRoot 'Start-ChristoCafe.ps1'); Description = 'Start CHRISTO CAFE and open the sign-in page' },
  @{ Name = 'Stop CHRISTO CAFE'; Script = 'Stop-ChristoCafe.ps1'; Description = 'Stop CHRISTO CAFE API and frontend processes started by its launcher' }
)) {
  $scriptPath = if ([IO.Path]::IsPathRooted($shortcutName.Script)) {
    $shortcutName.Script
  } else {
    Join-Path $PSScriptRoot $shortcutName.Script
  }
  if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
    throw "Required script does not exist: $scriptPath"
  }
  $linkPath = Join-Path $desktop "$($shortcutName.Name).lnk"
  $shortcut = $shell.CreateShortcut($linkPath)
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""
  $shortcut.WorkingDirectory = $projectRoot
  $shortcut.Description = $shortcutName.Description
  $shortcut.IconLocation = "$icon, 220"
  $shortcut.Save()
  Write-Host "Created $linkPath -> $powershell $($shortcut.Arguments)"
}
