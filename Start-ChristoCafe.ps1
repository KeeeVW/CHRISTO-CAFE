param([switch]$NoUi)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$stateDirectory = Join-Path $env:LOCALAPPDATA 'ChristoCafe'
$logDirectory = Join-Path $stateDirectory 'logs'
$statePath = Join-Path $stateDirectory 'services.json'
$envPath = Join-Path $projectRoot '.env'
$apiPort = 3100
$webPort = 5800
$mutex = $null
$mutexAcquired = $false

function Write-LauncherLog([string]$Message) {
  New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
  Add-Content -LiteralPath (Join-Path $logDirectory 'launcher.log') `
    -Value "[$(Get-Date -Format o)] $Message"
}

function Show-LauncherError([string]$Message) {
  try { Write-LauncherLog $Message } catch { Write-Error $_ }
  if ($NoUi) {
    Write-Error $Message
    return
  }
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show(
      "$Message`n`nLogs: $logDirectory",
      'CHRISTO CAFE could not start',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  } catch {
    Write-Error $Message
  }
}

function Read-EnvironmentValue([string]$Name, [string]$DefaultValue = '') {
  $line = Get-Content -LiteralPath $envPath |
    Where-Object { $_ -match "^\s*$([regex]::Escape($Name))\s*=" } |
    Select-Object -Last 1
  if (-not $line) { return $DefaultValue }
  return ($line -split '=', 2)[1].Trim().Trim('"').Trim("'")
}

function Test-ApiReady([string]$Uri) {
  try { return (Invoke-RestMethod -Uri $Uri -TimeoutSec 3).status -eq 'ok' } catch { return $false }
}

function Test-HttpEndpoint([string]$Uri) {
  try {
    $response = Invoke-WebRequest -Uri $Uri -UseBasicParsing -TimeoutSec 3
    return $response.StatusCode -ge 200 -and $response.StatusCode -lt 300
  } catch { return $false }
}

function Get-Listener([int]$Port) {
  $connection = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $connection) { return $null }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" `
    -ErrorAction SilentlyContinue
  if (-not $process) { return $null }
  $process | Add-Member -NotePropertyName ListeningAddress -NotePropertyValue $connection.LocalAddress -Force
  return $process
}

function Test-ExpectedProcess([object]$Process, [ValidateSet('api', 'web')][string]$Service) {
  if (-not $Process -or -not $Process.CommandLine) { return $false }
  $rootPattern = [regex]::Escape($projectRoot)
  if ($Process.CommandLine -notmatch $rootPattern) { return $false }
  if ($Service -eq 'api') {
    return $Process.CommandLine -match '(?i)apps\\api\\dist\\main\.js'
  }
  return $Process.CommandLine -match '(?i)vite\.js[" ]+\s*preview'
}

function Test-PortBindable([int]$Port) {
  $listener = $null
  try {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) { $listener.Stop() }
  }
}

function Wait-ForReady([ValidateSet('api', 'web')][string]$Service, [int]$TimeoutSeconds = 90) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    $ready = if ($Service -eq 'api') {
      Test-ApiReady "http://127.0.0.1:$apiPort/api/health"
    } else {
      (Test-HttpEndpoint "http://localhost:$webPort/") -and
        (Test-ApiReady "http://localhost:$webPort/api/health")
    }
    if ($ready) { return $true }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)
  return $false
}

function Save-LauncherState {
  $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding utf8
}

function Start-TrackedService([string]$ServiceName, [string]$LogFile) {
  $runner = Join-Path $projectRoot 'scripts\Start-ChristoCafe-Service.ps1'
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not (Test-Path -LiteralPath $powershell -PathType Leaf)) {
    $powershell = (Get-Command pwsh.exe -ErrorAction Stop).Source
  }
  $arguments = @(
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', "`"$runner`"",
    '-Service', $ServiceName,
    '-LogPath', "`"$LogFile`""
  )
  $process = Start-Process -FilePath $powershell -ArgumentList $arguments `
    -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru
  $state.services += [ordered]@{
    name = $ServiceName
    pid = $process.Id
    startedAt = (Get-Date).ToString('o')
    runner = $runner
    log = $LogFile
  }
  Save-LauncherState
}

function Ensure-ProductionBuild {
  $requiredFiles = @(
    (Join-Path $projectRoot 'apps\api\dist\main.js'),
    (Join-Path $projectRoot 'apps\api\dist\public\index.html'),
    (Join-Path $projectRoot 'apps\web\dist\index.html')
  )
  $missingFiles = @($requiredFiles | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
  if ($missingFiles.Count -gt 0) {
    throw "Production build artifacts are missing: $($missingFiles -join ', '). Rebuild locally before starting CHRISTO CAFE."
  }
}

try {
  New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
  Write-LauncherLog 'Native startup requested.'

  $installedStatePath = Join-Path $env:ProgramData 'CHRISTO-CAFE\install.json'
  if (Test-Path -LiteralPath $installedStatePath -PathType Leaf) {
    $installedState = Get-Content -LiteralPath $installedStatePath -Raw | ConvertFrom-Json
    if ([IO.Path]::GetFullPath($installedState.installRoot) -eq $projectRoot) {
      & (Join-Path $projectRoot 'scripts\Start-ChristoCafe-Standalone.ps1')
      if ($?) { exit 0 } else { exit 1 }
    }
  }

  if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
    throw "The local environment file is missing. Run scripts\Setup-ChristoCafe.ps1 to create it from .env.example."
  }
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js v24.19.0 is required. Install the project-matched runtime before starting.' }
  $nodeVersion = & $node.Source --version
  if ($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.19.0') {
    throw "Expected Node.js v24.19.0; found $nodeVersion."
  }

  $mutex = [Threading.Mutex]::new($false, 'Local\ChristoCafeLauncher')
  try { $mutexAcquired = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mutexAcquired = $true }
  if (-not $mutexAcquired) {
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline) {
      if ((Test-ApiReady "http://127.0.0.1:$apiPort/api/health") -and
          (Test-HttpEndpoint "http://127.0.0.1:$webPort/") -and
          (Test-ApiReady "http://127.0.0.1:$webPort/api/health")) {
        Start-Process 'http://127.0.0.1:5800' | Out-Null
        exit 0
      }
      Start-Sleep -Seconds 2
    }
    throw 'Another CHRISTO CAFE startup is in progress but did not become healthy within 120 seconds.'
  }

  $databaseUrl = Read-EnvironmentValue 'DATABASE_URL'
  try {
    $databaseUri = [Uri]::new($databaseUrl)
    if ($databaseUri.Scheme -notin @('postgres', 'postgresql') -or
        $databaseUri.Host -notin @('localhost', '127.0.0.1', '::1')) {
      throw 'The database URL is not local.'
    }
  } catch {
    throw 'DATABASE_URL must point to a PostgreSQL service on this computer.'
  }
  $serviceName = Read-EnvironmentValue 'POSTGRES_SERVICE_NAME' 'postgresql-x64-16'
  $databaseService = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
  if (-not $databaseService) {
    throw "Local PostgreSQL Windows service '$serviceName' was not found. Install PostgreSQL 16 before starting."
  }
  if ($databaseService.Status -ne 'Running') {
    Start-Service -Name $serviceName
    $databaseService.WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
  }

  $pgIsReady = Join-Path $env:ProgramFiles 'PostgreSQL\16\bin\pg_isready.exe'
  if (-not (Test-Path -LiteralPath $pgIsReady -PathType Leaf)) {
    throw "PostgreSQL readiness check was not found: $pgIsReady"
  }
  $databasePort = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
  $databaseUser = [Uri]::UnescapeDataString(($databaseUri.UserInfo -split ':', 2)[0])
  $databaseName = [Uri]::UnescapeDataString($databaseUri.AbsolutePath.TrimStart('/'))
  $databaseReady = $false
  $databaseDeadline = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $databaseDeadline) {
    & $pgIsReady --host $databaseUri.Host --port $databasePort --username $databaseUser --dbname $databaseName *> $null
    if ($LASTEXITCODE -eq 0) {
      $databaseReady = $true
      break
    }
    Start-Sleep -Seconds 2
  }
  if (-not $databaseReady) {
    throw "PostgreSQL did not accept connections at $($databaseUri.Host):$databasePort within 90 seconds."
  }

  if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'apps\api\node_modules\@prisma\client') -PathType Container)) {
    throw 'Prisma Client dependencies are missing. Run scripts\Setup-ChristoCafe.ps1 before starting.'
  }
  $previousEnvironmentFile = $env:CHRISTO_CAFE_ENV_FILE
  $previousDatabaseUrl = $env:DATABASE_URL
  $env:CHRISTO_CAFE_ENV_FILE = $envPath
  $env:DATABASE_URL = $databaseUrl
  Push-Location (Join-Path $projectRoot 'apps\api')
  try {
    $databaseProbe = Join-Path $projectRoot 'apps\api\scripts\check-local-database.cjs'
    if (-not (Test-Path -LiteralPath $databaseProbe -PathType Leaf)) {
      throw "The local database check script is missing: $databaseProbe"
    }
    & $node.Source $databaseProbe *> $null
    $databaseCheckExitCode = $LASTEXITCODE
    if ($databaseCheckExitCode -ne 0) {
      Write-LauncherLog "Authenticated local database check failed with exit code $databaseCheckExitCode."
      throw 'The configured local PostgreSQL database did not accept an authenticated query.'
    }
  } finally {
    Pop-Location
    if ($null -eq $previousEnvironmentFile) {
      Remove-Item Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue
    } else {
      $env:CHRISTO_CAFE_ENV_FILE = $previousEnvironmentFile
    }
    if ($null -eq $previousDatabaseUrl) {
      Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue
    } else {
      $env:DATABASE_URL = $previousDatabaseUrl
    }
  }

  Ensure-ProductionBuild
  $state = if (Test-Path -LiteralPath $statePath -PathType Leaf) {
    try { Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json } catch { throw "Launcher state is invalid: $statePath" }
  } else {
    [pscustomobject]@{ services = @() }
  }
  $state.services = @($state.services | Where-Object {
      $service = $_
      $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($service.pid)" -ErrorAction SilentlyContinue
      $process -and $process.CommandLine -like "*$($service.runner)*" -and
        $service.runner -like "$projectRoot*"
    })

  foreach ($service in @('api', 'web')) {
    $port = if ($service -eq 'api') { $apiPort } else { $webPort }
    $ready = if ($service -eq 'api') {
      Test-ApiReady "http://127.0.0.1:$apiPort/api/health"
    } else {
      (Test-HttpEndpoint "http://localhost:$webPort/") -and
        (Test-ApiReady "http://localhost:$webPort/api/health")
    }
    $listener = Get-Listener $port
    if ($ready -and (Test-ExpectedProcess $listener $service) -and
        $listener.ListeningAddress -in @('127.0.0.1', '::1')) { continue }
    if ($listener) {
      throw "Port $port is occupied by an unverified process (PID $($listener.ProcessId)); it was not stopped."
    }
    if (-not (Test-PortBindable $port)) {
      throw "Port $port is reserved and cannot be used. No process was stopped."
    }
    if ($ready) { throw "Port $port returned a health response from an unverified process; it was not reused." }

    $logFile = Join-Path $logDirectory "$service.log"
    Start-TrackedService $service $logFile
    if (-not (Wait-ForReady $service 120)) {
      $details = if (Test-Path -LiteralPath $logFile) { Get-Content -LiteralPath $logFile -Tail 25 | Out-String } else { 'No service log was created.' }
      throw "The $service service did not become healthy. Review $logFile.`n$details"
    }
  }

  if (-not (Test-ApiReady "http://127.0.0.1:$apiPort/api/health") -or
      -not (Test-HttpEndpoint "http://localhost:$webPort/") -or
      -not (Test-ApiReady "http://localhost:$webPort/api/health")) {
    throw 'The database, API, frontend, or frontend-to-API proxy did not pass its health check.'
  }
  Write-LauncherLog "Native PostgreSQL, API, and frontend are healthy on ports $apiPort and $webPort."
  Start-Process 'http://127.0.0.1:5800' | Out-Null
} catch {
  Show-LauncherError $_.Exception.Message
  exit 1
} finally {
  if ($mutexAcquired -and $mutex) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
}
