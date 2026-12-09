$ErrorActionPreference = 'Stop'
$installRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$startScript = Join-Path $PSScriptRoot 'Start-ChristoCafe-Standalone.ps1'
if (-not (Test-Path -LiteralPath $startScript -PathType Leaf)) {
  throw "The application launcher was not found: $startScript"
}

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'CHRISTO CAFE.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $powershell
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startScript`""
$shortcut.WorkingDirectory = $installRoot
$shortcut.Description = 'Start CHRISTO CAFE on this computer'
$shortcut.IconLocation = "$env:SystemRoot\System32\shell32.dll, 220"
$shortcut.Save()
Write-Host "Created $shortcutPath"
