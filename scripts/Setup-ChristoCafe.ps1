param(
  [switch]$ApplyMigrations,
  [switch]$Offline
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js 24.19.0 is required for this workspace.' }
$nodeVersion = & $node.Source --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.19.0') {
  throw "Expected Node.js v24.19.0; found $nodeVersion."
}
if (-not (Get-Command corepack -ErrorAction SilentlyContinue)) {
  throw 'Corepack is required. Install the project-matched Node.js runtime before setup.'
}
$pnpmVersion = & corepack pnpm --version
if ($LASTEXITCODE -ne 0 -or $pnpmVersion -ne '12.14.0') {
  throw "Expected pnpm 12.14.0 through Corepack; found $pnpmVersion."
}

$envPath = Join-Path $projectRoot '.env'
if (-not (Test-Path -LiteralPath $envPath -PathType Leaf)) {
  Copy-Item -LiteralPath (Join-Path $projectRoot '.env.example') -Destination $envPath
  Write-Host "Created $envPath from .env.example."
  Write-Host 'Set a private database password and finish local PostgreSQL setup, then run setup again.'
  exit 0
}

$databaseLine = Get-Content -LiteralPath $envPath |
  Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
  Select-Object -Last 1
if (-not $databaseLine) { throw 'DATABASE_URL is missing from .env.' }
$databaseUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
try {
  $databaseUri = [Uri]::new($databaseUrl)
  if ($databaseUri.Scheme -notin @('postgres', 'postgresql') -or
      $databaseUri.Host -notin @('localhost', '127.0.0.1', '::1')) {
    throw 'DATABASE_URL must point to a PostgreSQL service on this computer.'
  }
} catch {
  throw 'DATABASE_URL must be a valid PostgreSQL URL whose host is localhost or 127.0.0.1.'
}

$serviceNameLine = Get-Content -LiteralPath $envPath |
  Where-Object { $_ -match '^\s*POSTGRES_SERVICE_NAME\s*=' } |
  Select-Object -Last 1
$serviceName = if ($serviceNameLine) {
  ($serviceNameLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
} else {
  'postgresql-x64-16'
}
$service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if (-not $service) {
  throw "Local PostgreSQL Windows service '$serviceName' was not found. Install PostgreSQL 16 locally before setup."
}
Set-Service -Name $serviceName -StartupType Automatic
if ($service.Status -ne 'Running') {
  Start-Service -Name $serviceName
  $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
}

$pgIsReady = Join-Path $env:ProgramFiles 'PostgreSQL\16\bin\pg_isready.exe'
if (-not (Test-Path -LiteralPath $pgIsReady -PathType Leaf)) {
  throw "PostgreSQL 16 readiness tool was not found: $pgIsReady"
}
$connectionUser = [Uri]::UnescapeDataString(($databaseUri.UserInfo -split ':', 2)[0])
$connectionDatabase = [Uri]::UnescapeDataString($databaseUri.AbsolutePath.TrimStart('/'))
$connectionPort = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
& $pgIsReady --host $databaseUri.Host --port $connectionPort --username $connectionUser --dbname $connectionDatabase
if ($LASTEXITCODE -ne 0) {
  throw "PostgreSQL is not ready at $($databaseUri.Host):$connectionPort. No migration was run."
}

$installArguments = @('install', '--frozen-lockfile')
if ($Offline) { $installArguments += '--offline' }
& corepack pnpm @installArguments
if ($LASTEXITCODE -ne 0) {
  if ($Offline) {
    throw 'Offline dependency restore failed. Populate the pnpm store on a connected build computer, or use the standalone offline package.'
  }
  throw 'Dependency installation failed.'
}
& corepack pnpm db:generate
if ($LASTEXITCODE -ne 0) { throw 'Prisma Client generation failed.' }

if ($ApplyMigrations) {
  & corepack pnpm db:migrate
  if ($LASTEXITCODE -ne 0) { throw 'Database migrations failed. No destructive reset was attempted.' }
} else {
  Write-Host 'Dependencies and Prisma Client prepared. No database migration was run.'
  Write-Host 'Review a current backup, then rerun with -ApplyMigrations only when the target database is ready.'
}

Write-Host 'Setup checks passed. Use start.bat to start the local API and frontend.'
