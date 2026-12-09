# Shared runtime helpers for the CHRISTO CAFE launcher scripts
# (Start-, Stop-, Check- and Restart-ChristoCafe.ps1 in the project root).
#
# A process is treated as belonging to CHRISTO CAFE only when it is node.exe
# running one of this project's own entry files (matched by full path). Nothing
# else is ever stopped.

Set-StrictMode -Version 3.0

$script:ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$script:StateDirectory = Join-Path $env:LOCALAPPDATA 'ChristoCafe'
$script:LogDirectory = Join-Path $script:StateDirectory 'logs'
$script:StatePath = Join-Path $script:StateDirectory 'runtime.json'

function Get-ChristoCafePaths {
  [pscustomobject]@{
    ProjectRoot = $script:ProjectRoot
    EnvFile = Join-Path $script:ProjectRoot '.env'
    StateDirectory = $script:StateDirectory
    LogDirectory = $script:LogDirectory
    StatePath = $script:StatePath
    ApiEntry = Join-Path $script:ProjectRoot 'apps\api\dist\main.js'
    WebServer = Join-Path $script:ProjectRoot 'apps\api\scripts\Serve-ChristoCafeWeb.cjs'
    WebRoot = Join-Path $script:ProjectRoot 'apps\web\dist'
    DatabaseProbe = Join-Path $script:ProjectRoot 'apps\api\scripts\check-local-database.cjs'
    ApiDirectory = Join-Path $script:ProjectRoot 'apps\api'
  }
}

function Read-ChristoCafeEnvironment {
  param([string]$Path = (Get-ChristoCafePaths).EnvFile)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "The configuration file is missing: $Path. Copy .env.example to .env and set the database password."
  }
  $values = @{}
  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
      $values[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
    }
  }
  return $values
}

function Get-ChristoCafeConfig {
  $environment = Read-ChristoCafeEnvironment
  $databaseUrl = $environment['DATABASE_URL']
  if (-not $databaseUrl) { throw 'DATABASE_URL is missing from .env.' }
  try { $databaseUri = [Uri]::new($databaseUrl) } catch { throw 'DATABASE_URL in .env is not a valid PostgreSQL URL.' }
  if ($databaseUri.Scheme -notin @('postgres', 'postgresql') -or
      $databaseUri.Host -notin @('localhost', '127.0.0.1', '::1', '[::1]')) {
    throw 'DATABASE_URL must point to the PostgreSQL service on this computer (127.0.0.1).'
  }
  $webOrigin = if ($environment['WEB_ORIGIN']) { $environment['WEB_ORIGIN'] } else { 'http://localhost:5800' }
  $apiPort = if ($environment['API_PORT']) { [int]$environment['API_PORT'] } else { 3100 }
  $userInfo = $databaseUri.UserInfo -split ':', 2
  [pscustomobject]@{
    DatabaseUrl = $databaseUrl
    DatabaseHost = $databaseUri.Host
    DatabasePort = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
    DatabaseName = [Uri]::UnescapeDataString($databaseUri.AbsolutePath.TrimStart('/'))
    DatabaseUser = [Uri]::UnescapeDataString($userInfo[0])
    PostgresService = if ($environment['POSTGRES_SERVICE_NAME']) { $environment['POSTGRES_SERVICE_NAME'] } else { 'postgresql-x64-16' }
    ApiHost = '127.0.0.1'
    ApiPort = $apiPort
    WebOrigin = $webOrigin.TrimEnd('/')
    WebPort = ([Uri]$webOrigin).Port
    AppUrl = "$($webOrigin.TrimEnd('/'))/"
  }
}

function Write-ChristoCafeLog {
  param([string]$Message)
  New-Item -ItemType Directory -Path $script:LogDirectory -Force | Out-Null
  Add-Content -LiteralPath (Join-Path $script:LogDirectory 'launcher.log') -Value "[$(Get-Date -Format o)] $Message"
}

function Find-PostgresTool {
  param([Parameter(Mandatory)][string]$Name)
  $command = Get-Command "$Name.exe" -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($registryPath in 'HKLM:\SOFTWARE\PostgreSQL\Installations\*', 'HKLM:\SOFTWARE\WOW6432Node\PostgreSQL\Installations\*') {
    foreach ($installation in @(Get-ItemProperty $registryPath -ErrorAction SilentlyContinue)) {
      if ($installation.PSObject.Properties['BaseDirectory']) {
        $candidate = Join-Path $installation.BaseDirectory "bin\$Name.exe"
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
      }
    }
  }
  $known = Join-Path $env:ProgramFiles "PostgreSQL\16\bin\$Name.exe"
  if (Test-Path -LiteralPath $known -PathType Leaf) { return $known }
  return $null
}

function Get-NodeExecutable {
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js was not found. Install Node.js 24 (LTS) for this computer.' }
  $version = & $node.Source --version
  if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.') { throw 'Node.js could not be started.' }
  if ([int]$Matches[1] -lt 20) { throw "Node.js $version is too old. Node.js 24 is required." }
  return $node.Source
}

# ---------------------------------------------------------------------------
# Process ownership
# ---------------------------------------------------------------------------

function Get-ChristoCafeRole {
  # Returns 'api', 'web' or $null for a Win32_Process object.
  param($Process)
  if (-not $Process -or -not $Process.CommandLine) { return $null }
  $commandLine = $Process.CommandLine
  $name = "$($Process.Name)".ToLowerInvariant()
  $root = [regex]::Escape($script:ProjectRoot.TrimEnd('\'))
  # node.exe itself, or the hidden cmd.exe wrapper that starts node and writes its
  # log files (cmd /d /s /c ""C:\...\node.exe" "<entry>" 1>"<log>" 2>"<log>"");
  # the previous launcher used "cmd /c node ...".
  $isNode = $name -eq 'node.exe' -or
    ($name -eq 'cmd.exe' -and $commandLine -match '(?i)/c\s+"{0,2}(?:[^"]*\\)?node(?:\.exe)?"?\s')
  if ($isNode) {
    if ($commandLine -match "(?i)$root\\apps\\api\\dist\\main(\.js)?\b") { return 'api' }
    if ($commandLine -match "(?i)$root\\apps\\api\\scripts\\Serve-ChristoCafeWeb\.cjs") { return 'web' }
    # The previous launcher served the frontend with Vite preview.
    if ($commandLine -match "(?i)$root\\apps\\web\\node_modules\\vite\\bin\\vite\.js.*\bpreview\b") { return 'web' }
  }
  if ($name -in @('powershell.exe', 'pwsh.exe') -and
      $commandLine -match "(?i)-File\s+`"?$root\\scripts\\Start-ChristoCafe-Service\.ps1") { return 'runner' }
  return $null
}

function Get-ChristoCafeProcesses {
  # All processes that belong to this CHRISTO CAFE installation.
  param([ValidateSet('api', 'web', 'runner', 'any')][string]$Role = 'any')
  $candidates = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'powershell.exe' OR Name = 'pwsh.exe' OR Name = 'cmd.exe'" -ErrorAction SilentlyContinue)
  foreach ($process in $candidates) {
    $processRole = Get-ChristoCafeRole $process
    if ($processRole -and ($Role -eq 'any' -or $Role -eq $processRole)) {
      $process | Add-Member -NotePropertyName ChristoCafeRole -NotePropertyValue $processRole -Force -PassThru
    }
  }
}

function Get-PortOwner {
  # Describes who listens on a TCP port: $null when free.
  param([Parameter(Mandatory)][int]$Port)
  $connections = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
  if (-not $connections) { return $null }
  $owningPid = $connections[0].OwningProcess
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $owningPid" -ErrorAction SilentlyContinue
  [pscustomobject]@{
    Port = $Port
    ProcessId = $owningPid
    Name = if ($process) { $process.Name } else { 'unknown (process exited or access denied)' }
    CommandLine = if ($process) { $process.CommandLine } else { $null }
    Addresses = @($connections | ForEach-Object LocalAddress | Sort-Object -Unique)
    Role = Get-ChristoCafeRole $process
    Process = $process
  }
}

function Format-PortOwner {
  param($Owner)
  if (-not $Owner) { return 'free' }
  $commandLine = if ($Owner.CommandLine) { $Owner.CommandLine } else { 'command line unavailable' }
  "PID $($Owner.ProcessId) ($($Owner.Name)): $commandLine"
}

function Stop-ChristoCafeProcess {
  # Stops one confirmed CHRISTO CAFE process (and its children), re-verifying
  # identity immediately before stopping so a reused PID is never killed.
  param([Parameter(Mandatory)]$Process)
  $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($Process.ProcessId)" -ErrorAction SilentlyContinue
  if (-not $current) { return $false }
  if ($Process.CreationDate -and $current.CreationDate -ne $Process.CreationDate) { return $false }
  if (-not (Get-ChristoCafeRole $current)) { return $false }
  $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($current.ProcessId)" -ErrorAction SilentlyContinue |
      Where-Object { Get-ChristoCafeRole $_ })
  foreach ($child in $children) { [void](Stop-ChristoCafeProcess $child) }
  try {
    Stop-Process -Id $current.ProcessId -Force -ErrorAction Stop
  } catch {
    if (Get-Process -Id $current.ProcessId -ErrorAction SilentlyContinue) { throw }
  }
  try { Wait-Process -Id $current.ProcessId -Timeout 10 -ErrorAction SilentlyContinue } catch { }
  return $true
}

# ---------------------------------------------------------------------------
# Health checks
# ---------------------------------------------------------------------------

function Invoke-LocalHttp {
  # Plain HTTP GET to a local address. Returns status, body and headers, or a
  # status of 0 when nothing answered. Never throws.
  param([Parameter(Mandatory)][string]$Uri, [int]$TimeoutSeconds = 5)
  $request = [Net.HttpWebRequest]::Create($Uri)
  $request.Method = 'GET'
  $request.Timeout = $TimeoutSeconds * 1000
  $request.ReadWriteTimeout = $TimeoutSeconds * 1000
  $request.Proxy = $null
  $request.KeepAlive = $false
  $response = $null
  try {
    try { $response = $request.GetResponse() } catch [Net.WebException] { $response = $_.Exception.Response }
    if (-not $response) { return [pscustomobject]@{ Status = 0; Body = ''; Headers = @{} } }
    $reader = [IO.StreamReader]::new($response.GetResponseStream())
    try { $body = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $headers = @{}
    foreach ($key in $response.Headers.AllKeys) { $headers[$key.ToLowerInvariant()] = $response.Headers[$key] }
    return [pscustomobject]@{ Status = [int]$response.StatusCode; Body = $body; Headers = $headers }
  } catch {
    return [pscustomobject]@{ Status = 0; Body = ''; Headers = @{} }
  } finally {
    if ($response) { $response.Dispose() }
  }
}

function Test-ApiHealthy {
  param([Parameter(Mandatory)][string]$BaseUrl)
  $result = Invoke-LocalHttp "$($BaseUrl.TrimEnd('/'))/api/health"
  if ($result.Status -ne 200) { return $false }
  try { $body = $result.Body | ConvertFrom-Json } catch { return $false }
  return ($body.status -eq 'ok' -and $body.database -eq 'ok')
}

function Test-WebHealthy {
  # The page, its script/style assets and the /api proxy must all work.
  param([Parameter(Mandatory)][string]$AppUrl)
  $page = Invoke-LocalHttp $AppUrl
  if ($page.Status -ne 200 -or $page.Body -notmatch 'id="root"') { return $false }
  $assets = @([regex]::Matches($page.Body, '(?:src|href)="(/[^"]+\.(?:js|css))"') | ForEach-Object { $_.Groups[1].Value })
  if ($assets.Count -eq 0) { return $false }
  foreach ($asset in $assets) {
    if ((Invoke-LocalHttp ([Uri]::new([Uri]$AppUrl, $asset).AbsoluteUri)).Status -ne 200) { return $false }
  }
  return (Test-ApiHealthy $AppUrl)
}

function Test-DatabaseReady {
  # pg_isready, then an authenticated query with the application's credentials.
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$Node)
  $paths = Get-ChristoCafePaths
  $pgIsReady = Find-PostgresTool 'pg_isready'
  if (-not $pgIsReady) { return [pscustomobject]@{ Ready = $false; Detail = 'PostgreSQL tools (pg_isready) were not found.' } }
  & $pgIsReady --host $Config.DatabaseHost --port $Config.DatabasePort --dbname $Config.DatabaseName --username $Config.DatabaseUser *> $null
  if ($LASTEXITCODE -ne 0) {
    return [pscustomobject]@{ Ready = $false; Detail = "PostgreSQL is not accepting connections on $($Config.DatabaseHost):$($Config.DatabasePort)." }
  }
  $previous = @{ CHRISTO_CAFE_ENV_FILE = $env:CHRISTO_CAFE_ENV_FILE }
  $env:CHRISTO_CAFE_ENV_FILE = $paths.EnvFile
  Push-Location $paths.ApiDirectory
  try {
    $output = & $Node $paths.DatabaseProbe 2>&1
    $ok = $LASTEXITCODE -eq 0
  } finally {
    Pop-Location
    if ($null -eq $previous.CHRISTO_CAFE_ENV_FILE) { Remove-Item Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue }
    else { $env:CHRISTO_CAFE_ENV_FILE = $previous.CHRISTO_CAFE_ENV_FILE }
  }
  if (-not $ok) {
    return [pscustomobject]@{ Ready = $false; Detail = "The database rejected the application's credentials or query: $($output -join ' ')" }
  }
  return [pscustomobject]@{ Ready = $true; Detail = "Database '$($Config.DatabaseName)' answered an authenticated query." }
}

# ---------------------------------------------------------------------------
# Runtime state (informational; ownership is always re-verified from the process)
# ---------------------------------------------------------------------------

function Save-ChristoCafeState {
  param([Parameter(Mandatory)][hashtable]$Services)
  New-Item -ItemType Directory -Path $script:StateDirectory -Force | Out-Null
  [ordered]@{ updatedAt = (Get-Date).ToString('o'); projectRoot = $script:ProjectRoot; services = $Services } |
    ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $script:StatePath -Encoding UTF8
}

function Clear-ChristoCafeState {
  Remove-Item -LiteralPath $script:StatePath -Force -ErrorAction SilentlyContinue
  # Written by launchers before this version.
  Remove-Item -LiteralPath (Join-Path $script:StateDirectory 'services.json') -Force -ErrorAction SilentlyContinue
}

Export-ModuleMember -Function *-ChristoCafe*, Find-PostgresTool, Get-NodeExecutable, Get-PortOwner, Format-PortOwner,
  Invoke-LocalHttp, Test-ApiHealthy, Test-WebHealthy, Test-DatabaseReady, Write-ChristoCafeLog
