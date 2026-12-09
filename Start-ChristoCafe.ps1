<#
.SYNOPSIS
  Starts CHRISTO CAFE on this computer and opens it in the browser.

.DESCRIPTION
  1. Checks the configuration, Node.js and the local PostgreSQL service/database.
  2. Reuses CHRISTO CAFE servers that are already running and healthy, so
     repeated clicks never start duplicates.
  3. Starts the API (127.0.0.1:3100) and the web server (localhost:5800) as
     hidden background processes that keep running after this window closes.
  4. Waits until both answer their health checks, then opens http://localhost:5800.

  A port held by any other program is reported and left alone; ports are never
  changed silently. No Docker, internet connection or cloud service is used.

.PARAMETER NoBrowser
  Do not open the browser after a successful start.

.PARAMETER NoUi
  Report errors in the console instead of a message box (for scripts and tests).
#>
param(
  [switch]$NoBrowser,
  [switch]$NoUi
)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\ChristoCafe.Runtime.psm1') -Force
$paths = Get-ChristoCafePaths
$mutex = $null
$mutexAcquired = $false

function Write-Step([string]$Message) {
  Write-Host "  $Message"
  Write-ChristoCafeLog $Message
}

function Show-StartupError([string]$Message) {
  Write-ChristoCafeLog "Startup failed: $Message"
  Write-Host ''
  Write-Host "CHRISTO CAFE could not start:`n$Message" -ForegroundColor Red
  Write-Host "Logs: $($paths.LogDirectory)"
  if ($NoUi) { return }
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show(
      "$Message`n`nLogs: $($paths.LogDirectory)",
      'CHRISTO CAFE could not start',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error)
  } catch { }
}

function Wait-Until([scriptblock]$Condition, [int]$TimeoutSeconds, $Process) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    if (& $Condition) { return $true }
    if ($Process -and $Process.HasExited) { return $false }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  return (& $Condition)
}

function Start-ChristoCafeService {
  param(
    [ValidateSet('api', 'web')][string]$Role,
    [string]$Node,
    [string]$Entry,
    [string]$WorkingDirectory,
    [hashtable]$Environment,
    [scriptblock]$HealthCheck
  )
  $stdout = Join-Path $paths.LogDirectory "$Role.log"
  $stderr = Join-Path $paths.LogDirectory "$Role.error.log"
  foreach ($log in $stdout, $stderr) {
    if (Test-Path -LiteralPath $log) { Move-Item -LiteralPath $log -Destination "$log.previous" -Force }
  }

  # The server runs under a hidden cmd.exe that writes its output to the log files.
  # (Start-Process -RedirectStandardOutput would make the server inherit this
  # script's own output handles, so anything piping the launcher's output would
  # wait until the server stopped.) The environment is inherited from here.
  $saved = @{}
  foreach ($key in $Environment.Keys) {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    [Environment]::SetEnvironmentVariable($key, $Environment[$key], 'Process')
  }
  try {
    $command = "/d /s /c `"`"$Node`" `"$Entry`" 1>`"$stdout`" 2>`"$stderr`"`""
    $wrapper = Start-Process -FilePath $env:ComSpec -ArgumentList $command -WorkingDirectory $WorkingDirectory `
      -WindowStyle Hidden -PassThru
  } finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
  }

  $found = @{ server = $null }
  $healthy = Wait-Until {
    if (-not $found.server) {
      $found.server = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($wrapper.Id) AND Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Select-Object -First 1
    }
    $found.server -and (& $HealthCheck)
  } 90 $wrapper

  if (-not $healthy) {
    $details = @($stderr, $stdout) | Where-Object { Test-Path -LiteralPath $_ } |
      ForEach-Object { Get-Content -LiteralPath $_ -Tail 15 } | Out-String
    if (-not $wrapper.HasExited) {
      $info = Get-CimInstance Win32_Process -Filter "ProcessId = $($wrapper.Id)" -ErrorAction SilentlyContinue
      if ($info) { [void](Stop-ChristoCafeProcess $info) }
    }
    throw "The $Role server did not become healthy.`n$($details.Trim())"
  }
  return [ordered]@{ pid = $found.server.ProcessId; createdAt = "$($found.server.CreationDate)"; wrapperPid = $wrapper.Id; entry = $Entry; log = $stdout }
}

try {
  Write-Host 'Starting CHRISTO CAFE...' -ForegroundColor Cyan
  Write-ChristoCafeLog 'Startup requested.'

  # Only one launcher at a time; a second click waits for the first.
  $mutex = [Threading.Mutex]::new($false, 'Local\ChristoCafeLauncher')
  try { $mutexAcquired = $mutex.WaitOne([TimeSpan]::FromSeconds(150)) } catch [Threading.AbandonedMutexException] { $mutexAcquired = $true }
  if (-not $mutexAcquired) { throw 'Another CHRISTO CAFE start or stop is still running. Try again in a minute.' }

  $config = Get-ChristoCafeConfig
  $node = Get-NodeExecutable
  Write-Step "Node.js $(& $node --version) found."

  # --- Database -------------------------------------------------------------
  $service = Get-Service -Name $config.PostgresService -ErrorAction SilentlyContinue
  if (-not $service) {
    throw "The PostgreSQL Windows service '$($config.PostgresService)' is not installed on this computer."
  }
  if ($service.Status -ne 'Running') {
    Write-Step "Starting the PostgreSQL service ($($config.PostgresService))..."
    try {
      Start-Service -Name $config.PostgresService
      $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
    } catch {
      throw "The PostgreSQL service '$($config.PostgresService)' is stopped and could not be started ($($_.Exception.Message)). Start it from Windows Services (services.msc) or run this shortcut as administrator once."
    }
  }
  $database = $null
  $databaseDeadline = (Get-Date).AddSeconds(60)
  do {
    $database = Test-DatabaseReady -Config $config -Node $node
    if ($database.Ready) { break }
    Start-Sleep -Seconds 2
  } while ((Get-Date) -lt $databaseDeadline)
  if (-not $database.Ready) { throw $database.Detail }
  Write-Step $database.Detail

  # --- Build artifacts ----------------------------------------------------
  # (The generated Prisma client was already exercised by the database check above.)
  $missing = @($paths.ApiEntry, $paths.WebServer, (Join-Path $paths.WebRoot 'index.html')) |
    Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) }
  if ($missing) {
    throw "The application is not built: $($missing -join ', ').`nBuild it once with:  corepack pnpm install --offline; corepack pnpm db:generate; corepack pnpm build"
  }

  # --- Servers ------------------------------------------------------------
  $apiUrl = "http://$($config.ApiHost):$($config.ApiPort)"
  $services = [ordered]@{}
  $plan = @(
    @{ Role = 'api'; Port = $config.ApiPort; Entry = $paths.ApiEntry; WorkingDirectory = $paths.ApiDirectory
       Environment = @{
         NODE_ENV = 'production'; CHRISTO_CAFE_ENV_FILE = $paths.EnvFile; API_HOST = $config.ApiHost
         API_PORT = "$($config.ApiPort)"; WEB_ORIGIN = $config.WebOrigin; CHECKPOINT_DISABLE = '1'
       }
       Health = { Test-ApiHealthy $apiUrl } },
    @{ Role = 'web'; Port = $config.WebPort; Entry = $paths.WebServer; WorkingDirectory = $paths.ProjectRoot
       Environment = @{
         CHRISTO_CAFE_WEB_ROOT = $paths.WebRoot; WEB_HOST = '127.0.0.1'; WEB_PORT = "$($config.WebPort)"
         API_PORT = "$($config.ApiPort)"
       }
       Health = { Test-WebHealthy $config.AppUrl } }
  )

  # Check every port first, so a conflict never leaves a half-started system.
  foreach ($item in $plan) {
    $owner = Get-PortOwner $item.Port
    if ($owner -and -not $owner.Role) {
      throw "Port $($item.Port) is needed by CHRISTO CAFE but is used by another program:`n$(Format-PortOwner $owner)`nThat program was not stopped. Close it, then start CHRISTO CAFE again."
    }
  }

  foreach ($item in $plan) {
    $role = $item.Role
    $owner = Get-PortOwner $item.Port
    $isCurrentServer = $owner -and $owner.Role -eq $role -and $owner.Process.Name -eq 'node.exe' -and
      $owner.CommandLine -like "*$($item.Entry)*"

    if ($owner -and -not $owner.Role) {
      throw "Port $($item.Port) is needed by CHRISTO CAFE but is used by another program:`n$(Format-PortOwner $owner)`nThat program was not stopped. Close it, then start CHRISTO CAFE again."
    }
    if ($isCurrentServer -and (& $item.Health)) {
      Write-Step "The $role server is already running and healthy (PID $($owner.ProcessId)); reusing it."
      $services[$role] = [ordered]@{ pid = $owner.ProcessId; createdAt = "$($owner.Process.CreationDate)"; entry = $item.Entry; reused = $true }
      continue
    }

    # Clear CHRISTO CAFE processes of this role that are unhealthy, half-started
    # or from the previous launcher, so exactly one server ends up running.
    $stale = @(Get-ChristoCafeProcesses -Role $role) + @(if ($role -eq 'web') { Get-ChristoCafeProcesses -Role runner })
    foreach ($process in $stale) {
      Write-Step "Stopping an earlier CHRISTO CAFE $($process.ChristoCafeRole) process (PID $($process.ProcessId))."
      [void](Stop-ChristoCafeProcess $process)
    }
    if (-not (Wait-Until { -not (Get-PortOwner $item.Port) } 15 $null)) {
      throw "Port $($item.Port) is still in use after stopping CHRISTO CAFE processes:`n$(Format-PortOwner (Get-PortOwner $item.Port))"
    }

    Write-Step "Starting the $role server on port $($item.Port)..."
    $services[$role] = Start-ChristoCafeService -Role $role -Node $node -Entry $item.Entry `
      -WorkingDirectory $item.WorkingDirectory -Environment $item.Environment -HealthCheck $item.Health
    Write-Step "The $role server is healthy (PID $($services[$role].pid))."
  }
  Save-ChristoCafeState -Services $services

  Write-Host ''
  Write-Host "CHRISTO CAFE is running at $($config.AppUrl)" -ForegroundColor Green
  Write-ChristoCafeLog "CHRISTO CAFE is running at $($config.AppUrl)."
  if (-not $NoBrowser) { Start-Process $config.AppUrl | Out-Null }
  exit 0
} catch {
  Show-StartupError $_.Exception.Message
  exit 1
} finally {
  if ($mutexAcquired -and $mutex) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
}
