param(
  [Parameter(Mandatory = $true)]
  [string]$BackupFile,
  [string]$EnvironmentFile
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $BackupFile -PathType Leaf)) { throw "Backup artifact not found: $BackupFile" }
$resolved = (Resolve-Path -LiteralPath $BackupFile).Path
$previousPassword = $env:PGPASSWORD
$manifestPath = Join-Path (Split-Path -Parent $resolved) 'manifest.json'
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $entry = $manifest.files |
    Where-Object path -eq (Split-Path -Leaf $resolved) |
    Select-Object -First 1
  if (-not $entry) { throw 'The dump is not listed in its backup manifest.' }
  $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $resolved).Hash.ToLowerInvariant()
  if ($entry.bytes -ne (Get-Item -LiteralPath $resolved).Length -or
      $entry.sha256.ToLowerInvariant() -ne $actualHash) {
    throw 'The dump does not match the size and SHA-256 recorded in its manifest.'
  }
}

$environmentPath = $EnvironmentFile
if (-not $environmentPath) {
  $programDataEnvironment = Join-Path $env:ProgramData 'CHRISTO-CAFE\.env'
  $root = Split-Path -Parent $PSScriptRoot
  $environmentPath = if (Test-Path -LiteralPath $programDataEnvironment) {
    $programDataEnvironment
  } else {
    Join-Path $root '.env'
  }
}
if (-not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
  throw "Application environment file not found: $environmentPath"
}

function Find-PostgresBinary([string]$Name) {
  $command = Get-Command "$Name.exe" -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  $knownPath = Join-Path $env:ProgramFiles "PostgreSQL\16\bin\$Name.exe"
  if (Test-Path -LiteralPath $knownPath -PathType Leaf) { return $knownPath }
  return $null
}

$psql = Find-PostgresBinary 'psql'
$pgRestore = Find-PostgresBinary 'pg_restore'
if (-not $psql -or -not $pgRestore) {
  throw 'PostgreSQL 16 restore tools (pg_restore and psql) are required for isolated backup verification.'
}

$databaseLine = Get-Content -LiteralPath $environmentPath |
  Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
  Select-Object -Last 1
if (-not $databaseLine) { throw 'DATABASE_URL is missing from the application environment file.' }
$databaseUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
$databaseUri = [Uri]::new($databaseUrl)
if ($databaseUri.Scheme -notin @('postgres', 'postgresql') -or
    $databaseUri.Host -notin @('localhost', '127.0.0.1', '::1')) {
  throw 'Isolated backup verification is restricted to the local PostgreSQL database.'
}

$serviceStatePath = Join-Path $env:ProgramData 'CHRISTO-CAFE\install.json'
if (Test-Path -LiteralPath $serviceStatePath) {
  $serviceState = Get-Content -LiteralPath $serviceStatePath -Raw | ConvertFrom-Json
  $serviceName = $serviceState.postgresServiceName
} else {
  $serviceLine = Get-Content -LiteralPath $environmentPath |
    Where-Object { $_ -match '^\s*POSTGRES_SERVICE_NAME\s*=' } |
    Select-Object -Last 1
  $serviceName = if ($serviceLine) {
    ($serviceLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
  } else {
    'postgresql-x64-16'
  }
}
$service = Get-Service -Name $serviceName -ErrorAction Stop
if ($service.Status -ne 'Running') {
  Start-Service -Name $serviceName
  $service.WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
}

$connectionHost = $databaseUri.Host
$connectionPort = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
$verifyDatabase = "christo_verify_$([Guid]::NewGuid().ToString('N').Substring(0, 12))"
$verifyDatabaseCreated = $false
# Prefer the application's own role when it is allowed to create databases, so
# verification can run unattended (for example from the daily backup task).
# Otherwise fall back to prompting for the postgres administrator password.
$userInfo = $databaseUri.UserInfo -split ':', 2
$verifyUser = [Uri]::UnescapeDataString($userInfo[0])
$env:PGPASSWORD = if ($userInfo.Count -gt 1) { [Uri]::UnescapeDataString($userInfo[1]) } else { '' }
$applicationDatabase = [Uri]::UnescapeDataString($databaseUri.AbsolutePath.TrimStart('/'))
$canCreate = & $psql --host $connectionHost --port $connectionPort --username $verifyUser --dbname $applicationDatabase `
  --no-password --tuples-only --no-align `
  --command 'SELECT rolcreatedb OR rolsuper FROM pg_roles WHERE rolname = current_user;' 2>$null
if ($LASTEXITCODE -ne 0 -or "$canCreate".Trim() -ne 't') {
  if (-not [Environment]::UserInteractive -or ([Environment]::GetCommandLineArgs() -match '(?i)^-NonInteractive$')) {
    throw 'The application database role cannot create databases, and no administrator password can be requested in non-interactive mode.'
  }
  $verifyUser = 'postgres'
  $adminPassword = Read-Host 'Enter the PostgreSQL postgres administrator password for isolated restore verification' -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($adminPassword)
  try {
    $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
}

try {
  $connectionArguments = @('--host', $connectionHost, '--port', $connectionPort, '--username', $verifyUser, '--dbname', 'postgres', '--no-password')
  & $psql @connectionArguments --set ON_ERROR_STOP=1 --command "CREATE DATABASE $verifyDatabase"
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the isolated verification database. The live application database was not changed.' }
  $verifyDatabaseCreated = $true
  & $pgRestore --no-password --host $connectionHost --port $connectionPort --username $verifyUser `
    --dbname $verifyDatabase --no-owner --no-acl --exit-on-error $resolved
  if ($LASTEXITCODE -ne 0) { throw 'Backup restore verification failed in the isolated database.' }
  $tableCount = & $psql --host $connectionHost --port $connectionPort --username $verifyUser --dbname $verifyDatabase `
    --no-password --set ON_ERROR_STOP=1 --tuples-only --no-align `
    --command "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';"
  if ($LASTEXITCODE -ne 0 -or [int]$tableCount.Trim() -lt 1) {
    throw 'Backup restored but no public tables were found.'
  }
  $manifestPath = Join-Path (Split-Path -Parent $resolved) 'manifest.json'
  if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
    $expectedCounts = (Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json).rowCounts
    if (-not $expectedCounts) {
      Write-Output 'The manifest has no row counts (made before the application was rebuilt); only the restore was checked.'
      $expectedCounts = [pscustomobject]@{}
    }
    foreach ($property in @($expectedCounts.PSObject.Properties)) {
      if ($property.Name -notmatch '^[A-Za-z]+$') { throw "Unexpected table name in manifest: $($property.Name)" }
      # The SQL goes through standard input: Windows PowerShell 5.1 strips the
      # double quotes around the table name when passing it as an argument.
      $actual = "SELECT count(*) FROM public.`"$($property.Name)`";" |
        & $psql --host $connectionHost --port $connectionPort --username $verifyUser --dbname $verifyDatabase `
          --no-password --set ON_ERROR_STOP=1 --tuples-only --no-align --quiet
      if ($LASTEXITCODE -ne 0 -or [int]"$actual".Trim() -ne [int]$property.Value) {
        throw "Restored row count for $($property.Name) is $("$actual".Trim()); the manifest expects $($property.Value)."
      }
    }
    Write-Output "Restored row counts match the manifest for $(@($expectedCounts.PSObject.Properties).Count) tables."
  }
} finally {
  if ($verifyDatabaseCreated) {
    & $psql @connectionArguments --command "DROP DATABASE IF EXISTS $verifyDatabase" *> $null
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "Could not remove the isolated verification database $verifyDatabase. It contains only the restored backup; do not use it as the live database."
    }
  }
  if ($null -eq $previousPassword) {
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  } else {
    $env:PGPASSWORD = $previousPassword
  }
}

$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $resolved).Hash
Write-Output 'Backup restore verification passed in an isolated PostgreSQL database.'
Write-Output "SHA256: $hash"
