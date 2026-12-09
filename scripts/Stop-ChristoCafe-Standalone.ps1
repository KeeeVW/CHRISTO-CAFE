$ErrorActionPreference = 'Stop'
$programDataRoot = Join-Path $env:ProgramData 'CHRISTO-CAFE'
$statePath = Join-Path $programDataRoot 'api-process.json'

if (-not (Test-Path -LiteralPath $statePath)) {
  Write-Host 'The application API was not started by this shortcut. PostgreSQL was not stopped.'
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
    throw "PID $($service.pid) no longer belongs to CHRISTO CAFE. It was not stopped."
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
Write-Host 'The application API and frontend stopped. PostgreSQL remains running and its database was not changed.'
