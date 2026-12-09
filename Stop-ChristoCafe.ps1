<#
.SYNOPSIS
  Stops the CHRISTO CAFE API and web server on this computer.

.DESCRIPTION
  Stops only node.exe processes that run this project's own server files
  (apps\api\dist\main.js and apps\api\scripts\Serve-ChristoCafeWeb.cjs), plus
  the servers left by the previous launcher. Unrelated Node.js programs and
  unknown processes are never touched. PostgreSQL keeps running, and no data
  is changed.
#>
param([switch]$NoUi)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\ChristoCafe.Runtime.psm1') -Force
$mutex = $null
$mutexAcquired = $false

try {
  $mutex = [Threading.Mutex]::new($false, 'Local\ChristoCafeLauncher')
  try { $mutexAcquired = $mutex.WaitOne([TimeSpan]::FromSeconds(150)) } catch [Threading.AbandonedMutexException] { $mutexAcquired = $true }
  if (-not $mutexAcquired) { throw 'A CHRISTO CAFE start is still running. Try again in a minute.' }

  $processes = @(Get-ChristoCafeProcesses -Role any)
  $stopped = 0
  # Web server first, so the browser stops sending work before the API goes away.
  foreach ($process in @($processes | Sort-Object { switch ($_.ChristoCafeRole) { 'web' { 0 } 'runner' { 1 } default { 2 } } })) {
    if (Stop-ChristoCafeProcess $process) {
      $stopped++
      Write-Host "Stopped CHRISTO CAFE $($process.ChristoCafeRole) process (PID $($process.ProcessId))."
    }
  }
  Clear-ChristoCafeState

  $config = Get-ChristoCafeConfig
  foreach ($port in $config.ApiPort, $config.WebPort) {
    $owner = Get-PortOwner $port
    if ($owner) {
      Write-Warning "Port $port is still in use by another program, which was left running: $(Format-PortOwner $owner)"
    }
  }
  $message = if ($stopped) { "Stopped $stopped CHRISTO CAFE process(es)." } else { 'CHRISTO CAFE was not running.' }
  Write-Host "$message PostgreSQL and all data were left untouched." -ForegroundColor Green
  Write-ChristoCafeLog $message
  if (-not $NoUi) { Start-Sleep -Seconds 3 }
  exit 0
} catch {
  Write-ChristoCafeLog "Stop failed: $($_.Exception.Message)"
  Write-Host "CHRISTO CAFE could not be stopped: $($_.Exception.Message)" -ForegroundColor Red
  if (-not $NoUi) { Read-Host 'Press Enter to close' | Out-Null }
  exit 1
} finally {
  if ($mutexAcquired -and $mutex) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
}
