$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$installedStatePath = Join-Path $env:ProgramData 'CHRISTO-CAFE\install.json'
$statePath = Join-Path $env:LOCALAPPDATA 'ChristoCafe\services.json'

if (Test-Path -LiteralPath $installedStatePath -PathType Leaf) {
  $installedState = Get-Content -LiteralPath $installedStatePath -Raw | ConvertFrom-Json
  if ([IO.Path]::GetFullPath($installedState.installRoot) -eq $projectRoot) {
    & (Join-Path $projectRoot 'scripts\Stop-ChristoCafe-Standalone.ps1')
    if ($?) { exit 0 } else { exit 1 }
  }
}

if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) {
  Write-Host 'No launcher-owned application processes are recorded. PostgreSQL and its data were not touched.'
  exit 0
}

$state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
$allProcesses = @(Get-CimInstance Win32_Process)
$stoppedIds = [Collections.Generic.HashSet[int]]::new()
$stoppedCount = 0

function Get-DescendantProcesses([int]$ParentId, [object[]]$Processes) {
  foreach ($child in @($Processes | Where-Object ParentProcessId -eq $ParentId)) {
    Get-DescendantProcesses -ParentId $child.ProcessId -Processes $Processes
    $child
  }
}

foreach ($service in $state.services) {
  $runner = Get-CimInstance Win32_Process -Filter "ProcessId = $($service.pid)" -ErrorAction SilentlyContinue
  if (-not $runner) { continue }
  if ($runner.CommandLine -notlike "*$($service.runner)*" -or
      [IO.Path]::GetFullPath($service.runner) -notlike "$projectRoot*") {
    throw "Recorded PID $($service.pid) no longer matches its CHRISTO CAFE launcher. Nothing was stopped."
  }
  $ownedProcesses = @(Get-DescendantProcesses -ParentId ([int]$service.pid) -Processes $allProcesses)
  $ownedProcesses += $runner
  foreach ($process in $ownedProcesses) {
    $processId = [int]$process.ProcessId
    if (-not $stoppedIds.Add($processId)) { continue }

    $currentProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
    if (-not $currentProcess) { continue }
    if ($process.CreationDate -and $currentProcess.CreationDate -ne $process.CreationDate) {
      continue
    }

    try {
      Stop-Process -Id $processId -Force -ErrorAction Stop
      $stoppedCount++
    } catch {
      $remainingProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
      if ($remainingProcess -and
          (-not $process.CreationDate -or $remainingProcess.CreationDate -eq $process.CreationDate)) {
        throw
      }
    }
  }
}

Remove-Item -LiteralPath $statePath -Force
Write-Host "Stopped $stoppedCount launcher-owned application process(es). Already-exited processes were skipped. PostgreSQL and its data were not touched."
