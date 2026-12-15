param(
  # Report in the console only (for scripts); the desktop shortcut shows a message box.
  [switch]$NoUi
)

$ErrorActionPreference = 'Stop'
$programDataRoot = Join-Path $env:ProgramData 'CHRISTO-CAFE'
$statePath = Join-Path $programDataRoot 'api-process.json'

function Show-StopResult([string]$Message, [bool]$Failed) {
  Write-Host $Message
  if ($NoUi) { return }
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $icon = if ($Failed) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
    [Windows.Forms.MessageBox]::Show($Message, 'CHRISTO CAFE', [Windows.Forms.MessageBoxButtons]::OK, $icon) | Out-Null
  } catch { }
}

try {
  if (-not (Test-Path -LiteralPath $statePath)) {
    Show-StopResult 'CHRISTO CAFE is not running. Nothing was stopped; the database was not touched.' $false
    exit 0
  }

  $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
  $services = @()
  if ($state.api) { $services += $state.api }
  if ($state.web) { $services += $state.web }
  if ($services.Count -eq 0 -and $state.pid) { $services += $state }

  foreach ($service in @($services | Sort-Object { if ($_.entryPoint -like '*Serve-ChristoCafeWeb.cjs') { 0 } else { 1 } })) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($service.pid)" -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    if ($process.ExecutablePath -ne $service.executable -or
        $process.CommandLine -notlike "*$($service.entryPoint)*") {
      # The recorded process ended earlier and Windows reused its number for another program.
      continue
    }

    Stop-Process -Id ([int]$service.pid)
    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline -and (Get-Process -Id ([int]$service.pid) -ErrorAction SilentlyContinue)) {
      Start-Sleep -Milliseconds 250
    }
    if (Get-Process -Id ([int]$service.pid) -ErrorAction SilentlyContinue) {
      throw "Process $($service.pid) did not stop. PostgreSQL remains running and its data was not touched."
    }
  }

  Remove-Item -LiteralPath $statePath -Force
  Show-StopResult 'CHRISTO CAFE stopped. The database keeps running and no data was changed. Use the CHRISTO CAFE shortcut to open it again.' $false
} catch {
  Show-StopResult "CHRISTO CAFE could not be stopped: $($_.Exception.Message)" $true
  exit 1
}
