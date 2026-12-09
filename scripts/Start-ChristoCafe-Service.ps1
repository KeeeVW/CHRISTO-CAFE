param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('api', 'web')]
  [string]$Service,
  [Parameter(Mandatory = $true)]
  [string]$LogPath
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

function Invoke-CommandToLog([string]$Command, [string]$Mode) {
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $commandLine = "$Command $Mode `"$LogPath`" 2>&1"
    & $env:ComSpec /d /s /c $commandLine
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousPreference
  }
}

if ($Service -eq 'api') {
  $env:API_HOST = '127.0.0.1'
  $env:API_PORT = '3100'
  $env:WEB_ORIGIN = 'http://localhost:5800'
  $env:NODE_ENV = 'production'
  $env:CHRISTO_CAFE_ENV_FILE = Join-Path $projectRoot '.env'
  $databaseUrl = $env:DATABASE_URL
  if (-not $databaseUrl) {
    $databaseLine = Get-Content -LiteralPath (Join-Path $projectRoot '.env') |
      Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
      Select-Object -Last 1
    if (-not $databaseLine) { throw 'DATABASE_URL is missing from the project .env file.' }
    $databaseUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
  }
  $env:DATABASE_URL = $databaseUrl
  $apiEntry = Join-Path $projectRoot 'apps\api\dist\main.js'
  if (-not (Test-Path -LiteralPath $apiEntry -PathType Leaf)) {
    throw "The production API build is missing: $apiEntry"
  }
  $apiIndex = Join-Path $projectRoot 'apps\api\dist\public\index.html'
  if (-not (Test-Path -LiteralPath $apiIndex -PathType Leaf)) {
    throw "The production frontend copy for API static serving is missing: $apiIndex"
  }
  $exitCode = Invoke-CommandToLog "node --enable-source-maps `"$apiEntry`"" '>'
} else {
  $webIndex = Join-Path $projectRoot 'apps\web\dist\index.html'
  if (-not (Test-Path -LiteralPath $webIndex -PathType Leaf)) {
    throw "The production frontend build is missing: $webIndex"
  }
  $viteRoot = Join-Path $projectRoot 'apps\web'
  $viteEntry = Join-Path $viteRoot 'node_modules\vite\bin\vite.js'
  if (-not (Test-Path -LiteralPath $viteEntry -PathType Leaf)) {
    throw "The local Vite preview entry point is missing: $viteEntry"
  }
  $exitCode = Invoke-CommandToLog "node `"$viteEntry`" preview `"$viteRoot`" --host 127.0.0.1 --port 5800 --strictPort" '>'
}

exit $exitCode
