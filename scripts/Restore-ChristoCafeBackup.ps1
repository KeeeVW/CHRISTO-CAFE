param(
  [Parameter(Mandatory = $true)]
  [string]$BackupFile,
  [string]$EnvironmentFile,
  [switch]$Activate
)

$ErrorActionPreference = 'Stop'
$resolvedBackup = (Resolve-Path -LiteralPath $BackupFile -ErrorAction Stop).Path
$previousPassword = $env:PGPASSWORD
$manifestPath = Join-Path (Split-Path -Parent $resolvedBackup) 'manifest.json'
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $relativePath = Split-Path -Leaf $resolvedBackup
  $entry = $manifest.files | Where-Object path -eq $relativePath | Select-Object -First 1
  if (-not $entry) { throw 'The dump is not listed in its backup manifest.' }
  $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $resolvedBackup).Hash.ToLowerInvariant()
  if ($entry.bytes -ne (Get-Item -LiteralPath $resolvedBackup).Length -or
      $entry.sha256.ToLowerInvariant() -ne $actualHash) {
    throw 'The dump does not match the size and SHA-256 recorded in its manifest.'
  }
}
$environmentPath = $EnvironmentFile
if (-not $environmentPath) {
  $environmentPath = Join-Path $env:ProgramData 'CHRISTO-CAFE\.env'
}
if (-not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
  throw "Application environment file not found: $environmentPath"
}

function Find-PostgresBinary([string]$Name) {
  $command = Get-Command "$Name.exe" -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  $candidate = Join-Path $env:ProgramFiles "PostgreSQL\16\bin\$Name.exe"
  if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  return $null
}

$pgRestore = Find-PostgresBinary 'pg_restore'
$createdb = Find-PostgresBinary 'createdb'
$psql = Find-PostgresBinary 'psql'
if (-not $pgRestore -or -not $createdb -or -not $psql) {
  throw 'PostgreSQL 16 command-line tools (pg_restore, createdb, psql) are required.'
}

$databaseLine = Get-Content -LiteralPath $environmentPath |
  Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
  Select-Object -Last 1
if (-not $databaseLine) { throw 'DATABASE_URL is missing from the application environment file.' }
$databaseUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
$databaseUri = [Uri]::new($databaseUrl)
if ($databaseUri.Scheme -notin @('postgres', 'postgresql') -or
    $databaseUri.Host -notin @('localhost', '127.0.0.1', '::1')) {
  throw 'DATABASE_URL must point to a local PostgreSQL service.'
}
$applicationUser = [Uri]::UnescapeDataString(($databaseUri.UserInfo -split ':', 2)[0])
if ($applicationUser -notmatch '^[A-Za-z0-9_]+$') {
  throw 'DATABASE_URL must use a simple PostgreSQL role name for isolated recovery.'
}
$hostName = if ($databaseUri.Host) { $databaseUri.Host } else { '127.0.0.1' }
$port = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
$restoreDatabase = "christo_cafe_restore_$((Get-Date).ToString('yyyyMMdd_HHmmss'))"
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

$adminPassword = Read-Host 'Enter the PostgreSQL postgres administrator password' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($adminPassword)
try {
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
}

try {
  & $pgRestore --list $resolvedBackup *> $null
  if ($LASTEXITCODE -ne 0) { throw 'The selected file is not a readable PostgreSQL custom-format dump.' }

  $connectionArguments = @('--host', $hostName, '--port', $port, '--username', 'postgres', '--no-password')
  & $createdb @connectionArguments --owner $applicationUser --encoding UTF8 --template template0 $restoreDatabase
  if ($LASTEXITCODE -ne 0) {
    throw "Could not create the separate recovery database '$restoreDatabase'. No existing database was changed."
  }

  & $pgRestore --no-password --host $hostName --port $port --username postgres `
    --dbname $restoreDatabase --role $applicationUser --no-owner --no-acl --exit-on-error $resolvedBackup
  if ($LASTEXITCODE -ne 0) {
    throw "Restore failed in the separate database '$restoreDatabase'. It was left in place for inspection; the live database was not changed."
  }

  $tableCount = & $psql @connectionArguments --dbname $restoreDatabase --tuples-only --no-align `
    --command "SET ROLE $applicationUser; SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';"
  if ($LASTEXITCODE -ne 0 -or [int]$tableCount.Trim() -lt 1) {
    throw "The separate database '$restoreDatabase' restored but has no public tables. The live database was not changed."
  }

  if ($Activate) {
    $resolvedEnvironmentPath = (Resolve-Path -LiteralPath $environmentPath).Path
    $environmentContent = [IO.File]::ReadAllText($resolvedEnvironmentPath)
    $databaseSettingPattern = '(?m)^(\s*DATABASE_URL\s*=\s*)([^\r\n]*)$'
    $settingMatches = [regex]::Matches($environmentContent, $databaseSettingPattern)
    if ($settingMatches.Count -ne 1) {
      throw "Cannot activate the restored database: expected exactly one DATABASE_URL setting in $resolvedEnvironmentPath. The previous database remains configured."
    }
    if ($databaseUrl -notmatch '^(postgres(?:ql)?://[^/?#]+/)[^/?#]*(.*)$') {
      throw 'Cannot safely build the new local DATABASE_URL. The restored database remains separate and the previous configuration is unchanged.'
    }
    $newDatabaseUrl = "$($Matches[1])$restoreDatabase$($Matches[2])"
    $updatedEnvironment = [regex]::Replace(
      $environmentContent,
      $databaseSettingPattern,
      [Text.RegularExpressions.MatchEvaluator]{
        param($match)
        "$($match.Groups[1].Value)$newDatabaseUrl"
      }
    )
    $backupEnvironmentPath = "$resolvedEnvironmentPath.pre-restore-$(Get-Date -Format 'yyyyMMdd-HHmmss').bak"
    Copy-Item -LiteralPath $resolvedEnvironmentPath -Destination $backupEnvironmentPath
    $temporaryEnvironmentPath = "$resolvedEnvironmentPath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
      [IO.File]::WriteAllText($temporaryEnvironmentPath, $updatedEnvironment, [Text.UTF8Encoding]::new($false))
      Move-Item -LiteralPath $temporaryEnvironmentPath -Destination $resolvedEnvironmentPath -Force
    } finally {
      if (Test-Path -LiteralPath $temporaryEnvironmentPath) {
        Remove-Item -LiteralPath $temporaryEnvironmentPath -Force
      }
    }
  }

  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $resolvedBackup).Hash
  Write-Output "Backup restored to separate database: $restoreDatabase"
  Write-Output "Public tables: $($tableCount.Trim())"
  Write-Output "Backup SHA256: $hash"
  if ($Activate) {
    Write-Output "Application now uses the restored database. Previous environment file preserved at $backupEnvironmentPath"
    Write-Output 'The previous database was not changed or deleted.'
  } else {
    Write-Output 'The application connection settings were not changed. Validate this database before any deliberate cutover.'
  }
} finally {
  if ($null -eq $previousPassword) {
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  } else {
    $env:PGPASSWORD = $previousPassword
  }
}
