$ErrorActionPreference = 'Stop'
$installRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$programDataRoot = Join-Path $env:ProgramData 'CHRISTO-CAFE'
$logDirectory = Join-Path $programDataRoot 'logs'
$statePath = Join-Path $programDataRoot 'api-process.json'
$webPort = 5800
$mutex = $null
$mutexAcquired = $false

function Write-LauncherLog([string]$Message) {
  New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
  Add-Content -LiteralPath (Join-Path $logDirectory 'launcher.log') -Value "[$(Get-Date -Format o)] $Message"
}

function Show-LauncherError([string]$Message) {
  Write-LauncherLog $Message
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.MessageBox]::Show(
      "$Message`n`nLogs: $logDirectory",
      'CHRISTO CAFE could not start',
      [Windows.Forms.MessageBoxButtons]::OK,
      [Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  } catch {
    Write-Error $Message
  }
}

function Test-ApiReady([string]$Url) {
  try {
    $response = Invoke-RestMethod -Uri $Url -TimeoutSec 3
    return $response.status -eq 'ok'
  } catch {
    return $false
  }
}

function Test-WebReady([string]$Url) {
  try {
    $page = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3
    if ($page.StatusCode -lt 200 -or $page.StatusCode -ge 300 -or $page.Content -notmatch 'id="root"') {
      return $false
    }
    return Test-ApiReady "$($Url.TrimEnd('/'))/api/health"
  } catch {
    return $false
  }
}

function Open-ApplicationInChrome([string]$Url) {
  # Google Chrome if it is installed, otherwise Microsoft Edge (always present on
  # Windows 10/11). --app opens the system in its own window without tabs or an
  # address bar, like a desktop program. Closing that window does not stop the
  # local servers; the shortcut simply opens it again.
  $chrome = Get-Command chrome.exe -ErrorAction SilentlyContinue
  $candidates = @(
    $(if ($chrome) { $chrome.Source }),
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    $(if (${env:ProgramFiles(x86)}) {
        Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'
      }),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
    $(if (${env:ProgramFiles(x86)}) {
        Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
      }),
    (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } |
    Select-Object -Unique
  if (-not $candidates) {
    # No known browser: let Windows open the address with the default browser.
    Start-Process -FilePath $Url
    return
  }
  Start-Process -FilePath @($candidates)[0] -ArgumentList @("--app=$Url", '--start-maximized')
}

function Format-PortOwner([object]$Process) {
  if (-not $Process) { return 'The port owner could not be identified.' }
  $commandLine = if ($Process.CommandLine) { $Process.CommandLine } else { 'command line unavailable' }
  return "PID $($Process.ProcessId); command line: $commandLine"
}

function Test-PostgresReady([string]$Executable, [int]$Port) {
  & $Executable --host 127.0.0.1 --port $Port --username postgres --dbname postgres *> $null
  return $LASTEXITCODE -eq 0
}

function Get-ListeningProcess([int]$Port) {
  $connection = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $connection) { return $null }
  return Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" -ErrorAction SilentlyContinue
}

function Test-ExpectedProcess([object]$Process, [string]$EntryPoint) {
  if (-not $Process -or -not $Process.CommandLine) { return $false }
  return $Process.ExecutablePath -eq $node -and
    $Process.CommandLine.IndexOf($EntryPoint, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

try {
  $state = Get-Content -LiteralPath (Join-Path $programDataRoot 'install.json') -Raw | ConvertFrom-Json
  if ([IO.Path]::GetFullPath($state.installRoot) -ne $installRoot) {
    throw 'The application folder moved after installation. Reinstall the desktop shortcut from the current folder.'
  }
  $node = Join-Path $installRoot 'runtime\node.exe'
  $main = Join-Path $installRoot 'app\dist\main.js'
  $environmentPath = $state.environmentPath
  if (-not (Test-Path -LiteralPath $node -PathType Leaf) -or
      -not (Test-Path -LiteralPath $main -PathType Leaf) -or
      -not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
    throw 'A required application or configuration file is missing.'
  }

  $apiUrl = "http://127.0.0.1:$($state.apiPort)/api/health"
  $webUrl = 'http://localhost:5800/'
  $mutex = [Threading.Mutex]::new($false, 'Local\ChristoCafeStandaloneLauncher')
  try {
    $mutexAcquired = $mutex.WaitOne(0)
  } catch [Threading.AbandonedMutexException] {
    $mutexAcquired = $true
  }
  if (-not $mutexAcquired) {
    $deadline = (Get-Date).AddSeconds(120)
    while ((Get-Date) -lt $deadline -and
      (-not (Test-ApiReady $apiUrl) -or -not (Test-WebReady $webUrl))) {
      Start-Sleep -Seconds 2
    }
    if (-not (Test-ApiReady $apiUrl) -or -not (Test-WebReady $webUrl)) {
      throw 'Another CHRISTO CAFE startup is in progress, but the API and frontend did not become healthy within 120 seconds.'
    }
    Open-ApplicationInChrome $webUrl
    exit
  }

  $postgresService = Get-Service -Name $state.postgresServiceName -ErrorAction Stop
  # Right after Windows starts (the Startup shortcut), the automatic PostgreSQL
  # service may still be starting: give it time before trying to start it,
  # because starting a service needs administrator rights.
  $deadline = (Get-Date).AddSeconds(120)
  while ($postgresService.Status -ne 'Running' -and (Get-Date) -lt $deadline) {
    if ($postgresService.Status -eq 'Stopped' -and $postgresService.StartType -ne 'Automatic') { break }
    Start-Sleep -Seconds 2
    $postgresService = Get-Service -Name $state.postgresServiceName
  }
  if ($postgresService.Status -ne 'Running') {
    Start-Service -Name $state.postgresServiceName
    $deadline = (Get-Date).AddSeconds(90)
    do {
      Start-Sleep -Seconds 2
      $postgresService = Get-Service -Name $state.postgresServiceName
    } while ($postgresService.Status -ne 'Running' -and (Get-Date) -lt $deadline)
    if ($postgresService.Status -ne 'Running') { throw 'The local PostgreSQL service did not start.' }
  }

  $pgIsReady = Join-Path $env:ProgramFiles 'PostgreSQL\16\bin\pg_isready.exe'
  if (-not (Test-Path -LiteralPath $pgIsReady -PathType Leaf)) {
    throw "PostgreSQL readiness check was not found: $pgIsReady"
  }
  $deadline = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $deadline -and -not (Test-PostgresReady $pgIsReady ([int]$state.postgresPort))) {
    Start-Sleep -Seconds 2
  }
  if (-not (Test-PostgresReady $pgIsReady ([int]$state.postgresPort))) {
    throw 'The local PostgreSQL server did not become ready to accept database connections.'
  }

  $apiListener = Get-ListeningProcess ([int]$state.apiPort)
  $apiReady = Test-ApiReady $apiUrl
  if ($apiReady -and -not (Test-ExpectedProcess $apiListener $main)) {
    throw "Port $($state.apiPort) is serving a healthy API owned by an unexpected process. $(Format-PortOwner $apiListener) The process was not stopped."
  }
  if (-not $apiReady) {
    if ($apiListener) {
      throw "Port $($state.apiPort) is occupied by a process that is not a healthy CHRISTO CAFE API. $(Format-PortOwner $apiListener) The process was not stopped."
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $stdout = Join-Path $logDirectory "api-$stamp.log"
    $stderr = Join-Path $logDirectory "api-$stamp-error.log"
    $previousEnvironmentPath = $env:CHRISTO_CAFE_ENV_FILE
    $previousApiHost = $env:API_HOST
    $previousApiPort = $env:API_PORT
    $previousWebOrigin = $env:WEB_ORIGIN
    $env:CHRISTO_CAFE_ENV_FILE = $environmentPath
    $env:API_HOST = '127.0.0.1'
    $env:API_PORT = [string]$state.apiPort
    $env:WEB_ORIGIN = 'http://localhost:5800'
    try {
      $process = Start-Process -FilePath $node -ArgumentList "`"$main`"" `
        -WorkingDirectory (Join-Path $installRoot 'app') -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    } finally {
      if ($null -eq $previousEnvironmentPath) {
        Remove-Item Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue
      } else {
        $env:CHRISTO_CAFE_ENV_FILE = $previousEnvironmentPath
      }
      if ($null -eq $previousApiHost) { Remove-Item Env:\API_HOST -ErrorAction SilentlyContinue } else { $env:API_HOST = $previousApiHost }
      if ($null -eq $previousApiPort) { Remove-Item Env:\API_PORT -ErrorAction SilentlyContinue } else { $env:API_PORT = $previousApiPort }
      if ($null -eq $previousWebOrigin) { Remove-Item Env:\WEB_ORIGIN -ErrorAction SilentlyContinue } else { $env:WEB_ORIGIN = $previousWebOrigin }
    }
    $apiState = [ordered]@{
      pid = $process.Id
      executable = $node
      entryPoint = $main
      startedAt = (Get-Date).ToString('o')
    }
    $existingState = if (Test-Path -LiteralPath $statePath) {
      Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    } else {
      [pscustomobject]@{}
    }
    $existingState | Add-Member -MemberType NoteProperty -Name api -Value $apiState -Force
    $existingState | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8

    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline -and -not (Test-ApiReady $apiUrl)) {
      if (-not (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)) { break }
      Start-Sleep -Seconds 2
    }
    if (-not (Test-ApiReady $apiUrl)) {
      $details = if (Test-Path -LiteralPath $stderr) { Get-Content -LiteralPath $stderr -Tail 20 | Out-String } else { 'No API error log was created.' }
      throw "The API did not become ready.`n$details"
    }
  }

  $webServer = Join-Path $installRoot 'app\scripts\Serve-ChristoCafeWeb.cjs'
  $webListener = Get-ListeningProcess $webPort
  $webReady = Test-WebReady $webUrl
  if ($webReady -and -not (Test-ExpectedProcess $webListener $webServer)) {
    throw "Port $webPort is serving a healthy website owned by an unexpected process. $(Format-PortOwner $webListener) The process was not stopped."
  }
  if (-not $webReady) {
    if ($webListener) {
      throw "Port $webPort is occupied by a process that is not a healthy CHRISTO CAFE frontend. $(Format-PortOwner $webListener) The process was not stopped."
    }

    if (-not (Test-Path -LiteralPath $webServer -PathType Leaf)) {
      throw "The frontend server is missing: $webServer"
    }
    $webLog = Join-Path $logDirectory "web-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"
    $webErrorLog = Join-Path $logDirectory "web-$(Get-Date -Format 'yyyyMMdd-HHmmss')-error.log"
    $previousApiPort = $env:API_PORT
    $previousWebPort = $env:WEB_PORT
    $env:API_PORT = [string]$state.apiPort
    $env:WEB_PORT = [string]$webPort
    try {
      $webProcess = Start-Process -FilePath $node -ArgumentList "`"$webServer`"" `
        -WorkingDirectory (Join-Path $installRoot 'app') -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $webLog -RedirectStandardError $webErrorLog
    } finally {
      if ($null -eq $previousApiPort) { Remove-Item Env:\API_PORT -ErrorAction SilentlyContinue } else { $env:API_PORT = $previousApiPort }
      if ($null -eq $previousWebPort) { Remove-Item Env:\WEB_PORT -ErrorAction SilentlyContinue } else { $env:WEB_PORT = $previousWebPort }
    }

    $existingState = if (Test-Path -LiteralPath $statePath) {
      Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    } else {
      [pscustomobject]@{}
    }
    $webState = [ordered]@{
      pid = $webProcess.Id
      executable = $node
      entryPoint = $webServer
      startedAt = (Get-Date).ToString('o')
    }
    $existingState | Add-Member -MemberType NoteProperty -Name web -Value $webState -Force
    $existingState | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8

    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline -and -not (Test-WebReady $webUrl)) {
      if (-not (Get-Process -Id $webProcess.Id -ErrorAction SilentlyContinue)) { break }
      Start-Sleep -Seconds 1
    }
    if (-not (Test-WebReady $webUrl)) {
      $details = if (Test-Path -LiteralPath $webErrorLog) { Get-Content -LiteralPath $webErrorLog -Tail 20 | Out-String } else { 'No frontend error log was created.' }
      throw "The frontend did not become ready.`n$details"
    }
  }

  Write-LauncherLog 'API and frontend health checks passed on ports 3100 and 5800; opening the local application.'
  Open-ApplicationInChrome $webUrl
} catch {
  Show-LauncherError $_.Exception.Message
  exit 1
} finally {
  if ($mutexAcquired -and $mutex) { $mutex.ReleaseMutex() }
  if ($mutex) { $mutex.Dispose() }
}
