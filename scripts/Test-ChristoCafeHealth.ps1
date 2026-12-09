$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$installStatePath = Join-Path $env:ProgramData 'CHRISTO-CAFE\install.json'
$installState = if (Test-Path -LiteralPath $installStatePath -PathType Leaf) {
  Get-Content -LiteralPath $installStatePath -Raw | ConvertFrom-Json
} else {
  $null
}

if ($installState -and [IO.Path]::GetFullPath($installState.installRoot) -eq $projectRoot) {
  $environmentPath = $installState.environmentPath
  $node = Join-Path $projectRoot 'runtime\node.exe'
  $apiRoot = Join-Path $projectRoot 'app'
  $postgresServiceName = $installState.postgresServiceName
  $apiPort = [int]$installState.apiPort
} else {
  $environmentPath = Join-Path $projectRoot '.env'
  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  $node = if ($nodeCommand) { $nodeCommand.Source } else { $null }
  $apiRoot = Join-Path $projectRoot 'apps\api'
  $postgresServiceName = 'postgresql-x64-16'
  $apiPort = 3100
  if (Test-Path -LiteralPath $environmentPath -PathType Leaf) {
    $serviceLine = Get-Content -LiteralPath $environmentPath |
      Where-Object { $_ -match '^\s*POSTGRES_SERVICE_NAME\s*=' } |
      Select-Object -Last 1
    if ($serviceLine) {
      $postgresServiceName = ($serviceLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
    }
  }
}

$databaseStatus = 'unhealthy'
$postgresStatus = 'unavailable'
$apiStatus = 'unhealthy'
$frontendStatus = 'unhealthy'
$proxyStatus = 'unhealthy'
$databaseUri = $null
$previousEnvironmentFile = $env:CHRISTO_CAFE_ENV_FILE
$previousDatabaseUrl = $env:DATABASE_URL

try {
  if (-not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
    throw "Application environment file not found: $environmentPath"
  }
  $databaseLine = Get-Content -LiteralPath $environmentPath |
    Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
    Select-Object -Last 1
  if (-not $databaseLine) { throw 'DATABASE_URL is missing from the application environment file.' }
  $databaseUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
  $databaseUri = [Uri]::new($databaseUrl)
  if ($databaseUri.Scheme -notin @('postgres', 'postgresql') -or
      $databaseUri.Host -notin @('localhost', '127.0.0.1', '::1')) {
    throw 'DATABASE_URL must point to a PostgreSQL service on this computer.'
  }

  $service = Get-Service -Name $postgresServiceName -ErrorAction SilentlyContinue
  if ($service -and $service.Status -eq 'Running') {
    $pgIsReady = Join-Path $env:ProgramFiles 'PostgreSQL\16\bin\pg_isready.exe'
    $databasePort = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
    if (Test-Path -LiteralPath $pgIsReady -PathType Leaf) {
      & $pgIsReady --host $databaseUri.Host --port $databasePort --username postgres --dbname postgres *> $null
      if ($LASTEXITCODE -eq 0) { $postgresStatus = 'healthy' }
    }
  } elseif ($service) {
    $postgresStatus = "stopped ($($service.Status))"
  } else {
    $postgresStatus = "service '$postgresServiceName' not found"
  }

  if ($postgresStatus -eq 'healthy' -and $node -and
      (Test-Path -LiteralPath (Join-Path $apiRoot 'node_modules\@prisma\client') -PathType Container)) {
    $env:CHRISTO_CAFE_ENV_FILE = $environmentPath
    $env:DATABASE_URL = $databaseUrl
    Push-Location $apiRoot
    try {
      $databaseProbe = Join-Path $projectRoot 'apps\api\scripts\check-local-database.cjs'
      if (-not (Test-Path -LiteralPath $databaseProbe -PathType Leaf)) {
        throw "The local database check script is missing: $databaseProbe"
      }
      & $node $databaseProbe *> $null
      if ($LASTEXITCODE -eq 0) { $databaseStatus = 'healthy (authenticated query passed)' }
    } finally {
      Pop-Location
    }
  } elseif ($postgresStatus -eq 'healthy') {
    $databaseStatus = 'PostgreSQL is listening; authenticated application query could not run because Node.js/Prisma is unavailable.'
  }
} catch {
  $databaseStatus = "unhealthy: $($_.Exception.Message)"
} finally {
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

$apiUrl = "http://127.0.0.1:$apiPort/api/health"
$webUrl = 'http://localhost:5800/'
$proxyUrl = "$($webUrl.TrimEnd('/'))/api/health"
try {
  $apiResponse = Invoke-RestMethod -Uri $apiUrl -TimeoutSec 5
  if ($apiResponse.status -eq 'ok') { $apiStatus = 'healthy' }
} catch { }
try {
  $page = Invoke-WebRequest -Uri $webUrl -UseBasicParsing -TimeoutSec 5
  $assets = @([regex]::Matches($page.Content, '(?:src|href)="([^"]+\.(?:js|css))"') |
    ForEach-Object { $_.Groups[1].Value })
  if ($page.StatusCode -eq 200 -and $page.Content -match 'id="root"' -and $assets.Count -gt 0) {
    $allAssetsHealthy = $true
    foreach ($asset in $assets) {
      try {
        $assetResponse = Invoke-WebRequest -Uri ([Uri]::new([Uri]$webUrl, $asset)) `
          -Method Head -UseBasicParsing -TimeoutSec 5
        if ($assetResponse.StatusCode -ne 200) { $allAssetsHealthy = $false }
      } catch {
        $allAssetsHealthy = $false
      }
    }
    if ($allAssetsHealthy) { $frontendStatus = 'healthy' }
  }
} catch { }
try {
  $proxyResponse = Invoke-RestMethod -Uri $proxyUrl -TimeoutSec 5
  if ($proxyResponse.status -eq 'ok') { $proxyStatus = 'healthy' }
} catch { }

[pscustomobject]@{
  PostgreSQLService = $postgresStatus
  Database = $databaseStatus
  Api = $apiStatus
  Frontend = $frontendStatus
  FrontendApiProxy = $proxyStatus
  Url = $webUrl
}

if ($postgresStatus -ne 'healthy' -or
    $databaseStatus -notlike 'healthy*' -or
    $apiStatus -ne 'healthy' -or
    $frontendStatus -ne 'healthy' -or
    $proxyStatus -ne 'healthy') {
  exit 1
}
