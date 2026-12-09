param(
  # Default: CHRISTO_CAFE_BACKUP_DIR from the .env file, else C:\CHRISTO-CAFE-Backups.
  [string]$OutputDirectory,
  [ValidateSet('MANUAL', 'SHIFT_OPEN', 'SHIFT_CLOSE', 'DAILY')]
  [string]$Reason = 'MANUAL',
  [string]$ShiftId,
  [string]$EnvironmentFile
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$environmentPath = $EnvironmentFile
if (-not $environmentPath) {
  $programDataEnvironment = Join-Path $env:ProgramData 'CHRISTO-CAFE\.env'
  $environmentPath = if (Test-Path -LiteralPath $programDataEnvironment) {
    $programDataEnvironment
  } else {
    Join-Path $root '.env'
  }
}
if (-not $OutputDirectory) {
  $configured = if (Test-Path -LiteralPath $environmentPath) {
    Get-Content -LiteralPath $environmentPath | Where-Object { $_ -match '^\s*CHRISTO_CAFE_BACKUP_DIR\s*=' } |
      ForEach-Object { ($_ -split '=', 2)[1].Trim().Trim('"', "'") } | Select-Object -Last 1
  }
  $OutputDirectory = if ($configured) { $configured } else { 'C:\CHRISTO-CAFE-Backups' }
}
$mutex = [Threading.Mutex]::new($false, 'Local\ChristoCafeBackup')
$mutexAcquired = $false
$previousDatabaseUrl = $env:DATABASE_URL
$previousEnvironmentPath = $env:CHRISTO_CAFE_ENV_FILE
$previousPassword = $env:PGPASSWORD
Set-Location $root

function Find-PostgresBinary([string]$Name) {
  $command = Get-Command "$Name.exe" -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }

  $installationPaths = @(
    'HKLM:\SOFTWARE\PostgreSQL\Installations\*',
    'HKLM:\SOFTWARE\WOW6432Node\PostgreSQL\Installations\*'
  )
  foreach ($registryPath in $installationPaths) {
    foreach ($installation in (Get-ItemProperty $registryPath -ErrorAction SilentlyContinue)) {
      if ($installation.BaseDirectory) {
        $candidate = Join-Path $installation.BaseDirectory "bin\$Name.exe"
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
      }
    }
  }

  $knownPath = Join-Path $env:ProgramFiles "PostgreSQL\16\bin\$Name.exe"
  if (Test-Path -LiteralPath $knownPath -PathType Leaf) { return $knownPath }
  return $null
}

function Get-FileSha256([string]$Path) {
  $stream = [System.IO.File]::OpenRead($Path)
  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hashBytes = $sha256.ComputeHash($stream)
    return [BitConverter]::ToString($hashBytes).Replace('-', '')
  } finally {
    $sha256.Dispose()
    $stream.Dispose()
  }
}

try {
  try {
    $mutexAcquired = $mutex.WaitOne(0)
  } catch [Threading.AbandonedMutexException] {
    $mutexAcquired = $true
  }
  if (-not $mutexAcquired) {
    throw 'Another CHRISTO CAFE backup is already running. No second backup was started.'
  }
  if (-not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
    throw "Application environment file not found: $environmentPath"
  }

  $databaseLine = Get-Content -LiteralPath $environmentPath |
    Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
    Select-Object -Last 1
  if (-not $databaseLine) { throw 'DATABASE_URL is missing from the application environment file.' }
  $databaseUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
  try {
    $databaseUri = [Uri]::new($databaseUrl)
    if ($databaseUri.Scheme -notin @('postgres', 'postgresql')) { throw 'Unsupported database URL scheme.' }
    $userInfo = $databaseUri.UserInfo -split ':', 2
    $connectionUser = [Uri]::UnescapeDataString($userInfo[0])
    $connectionPassword = if ($userInfo.Count -gt 1) { [Uri]::UnescapeDataString($userInfo[1]) } else { '' }
    $connectionDatabase = [Uri]::UnescapeDataString($databaseUri.AbsolutePath.TrimStart('/'))
    $connectionHost = if ($databaseUri.Host) { $databaseUri.Host } else { 'localhost' }
    $connectionPort = if ($databaseUri.Port -gt 0) { $databaseUri.Port } else { 5432 }
  } catch {
    throw 'DATABASE_URL in the environment file is not a valid PostgreSQL connection URL.'
  }
  if (-not $connectionUser -or -not $connectionDatabase) {
    throw 'DATABASE_URL must specify a PostgreSQL username and database.'
  }
  if ($connectionHost -notin @('localhost', '127.0.0.1', '::1')) {
    throw 'Backups are restricted to the local PostgreSQL database.'
  }

  if ($Reason -eq 'DAILY') {
    $cairoZone = [TimeZoneInfo]::FindSystemTimeZoneById('Egypt Standard Time')
    $cairoNow = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::Now, $cairoZone)
    $cairoDate = $cairoNow.ToString('yyyy-MM-dd')
    if ($cairoNow.Hour -lt 8) {
      Write-Output "Daily backup not due yet; Cairo time is $($cairoNow.ToString('HH:mm'))."
      exit 0
    }
    if (Test-Path -LiteralPath $OutputDirectory) {
      $alreadyCreated = Get-ChildItem -LiteralPath $OutputDirectory -Filter 'manifest.json' -Recurse -File |
        ForEach-Object {
          try { Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json } catch { $null }
        } |
        Where-Object { $_ -and $_.reason -eq 'DAILY' -and $_.cairoBusinessDate -eq $cairoDate } |
        Select-Object -First 1
      if ($alreadyCreated) {
        Write-Output "Daily backup already exists for Cairo business date $cairoDate."
        exit 0
      }
    }
  } else {
    $cairoZone = [TimeZoneInfo]::FindSystemTimeZoneById('Egypt Standard Time')
    $cairoNow = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::Now, $cairoZone)
    $cairoDate = $cairoNow.ToString('yyyy-MM-dd')
  }

  New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
  $stamp = $cairoNow.ToString('yyyyMMdd-HHmmss')
  $safeShiftId = if ($ShiftId) { $ShiftId -replace '[^A-Za-z0-9-]', '' } else { 'unknown' }
  $runName = switch ($Reason) {
    'SHIFT_OPEN' { "shift-open-$safeShiftId-$stamp" }
    'SHIFT_CLOSE' { "shift-close-$safeShiftId-$stamp" }
    'DAILY' { "daily-$($cairoNow.ToString('yyyyMMdd'))-$stamp" }
    default { "manual-$stamp" }
  }
  $runDirectory = Join-Path $OutputDirectory $runName
  New-Item -ItemType Directory -Force -Path $runDirectory | Out-Null
  $dumpPath = Join-Path $runDirectory 'christo-cafe.dump'

  $pgDump = Find-PostgresBinary 'pg_dump'
  if (-not $pgDump) {
    throw 'PostgreSQL 16 pg_dump is unavailable. Install the PostgreSQL command-line tools before creating a backup.'
  }
  $pgIsReady = Find-PostgresBinary 'pg_isready'
  if (-not $pgIsReady) { throw 'PostgreSQL 16 pg_isready is unavailable.' }
  & $pgIsReady --host $connectionHost --port $connectionPort --username $connectionUser --dbname $connectionDatabase *> $null
  if ($LASTEXITCODE -ne 0) { throw 'The local PostgreSQL database is not ready. No backup was reported as successful.' }
  $env:PGPASSWORD = $connectionPassword
  & $pgDump --no-password --format=custom --host $connectionHost --port $connectionPort `
    --username $connectionUser --dbname $connectionDatabase --file $dumpPath
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $dumpPath -PathType Leaf)) {
    throw 'PostgreSQL dump creation failed.'
  }

  $exporterCandidates = @(
    (Join-Path $PSScriptRoot 'Export-ChristoCafeData.cjs'),
    (Join-Path $root 'app\scripts\Export-ChristoCafeData.cjs'),
    (Join-Path $root 'apps\api\scripts\Export-ChristoCafeData.cjs')
  )
  $exporter = $exporterCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (-not $exporter) { throw 'The database export script is missing from this installation.' }
  $nodeCandidates = @(
    (Join-Path $root 'runtime\node.exe'),
    (Join-Path $root '..\runtime\node.exe')
  )
  $node = $nodeCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (-not $node) {
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCommand) {
      throw 'Node.js was not found. Install Node.js or provide the bundled runtime before exporting business data.'
    }
    $node = $nodeCommand.Source
  }

  $env:DATABASE_URL = $databaseUrl
  $env:CHRISTO_CAFE_ENV_FILE = $environmentPath
  $exportOutput = & $node $exporter $runDirectory 2>&1
  if ($LASTEXITCODE -ne 0) {
    $exportOutput | Write-Error
    throw 'CSV and Excel exports failed. The dump alone is not being reported as a complete backup.'
  }
  $exportResult = ($exportOutput | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
  if (-not $exportResult.workbookPath -or -not (Test-Path -LiteralPath $exportResult.workbookPath)) {
    throw 'The export process did not produce the expected Excel workbook.'
  }

  $fileEntries = Get-ChildItem -LiteralPath $runDirectory -File -Recurse |
    Where-Object { $_.Name -ne 'manifest.json' } |
    ForEach-Object {
      $relativePath = $_.FullName.Substring($runDirectory.Length).TrimStart('\', '/')
      [ordered]@{
        path = $relativePath
        bytes = $_.Length
        sha256 = Get-FileSha256 $_.FullName
      }
    }
  $manifest = [ordered]@{
    formatVersion = 1
    reason = $Reason
    shiftId = $ShiftId
    generatedAt = [DateTimeOffset]::UtcNow.ToString('o')
    cairoBusinessDate = $cairoDate
    timezone = 'Africa/Cairo'
    backupDirectory = (Resolve-Path -LiteralPath $runDirectory).Path
    dumpFormat = 'PostgreSQL custom format'
    csvDirectory = 'csv'
    workbook = 'CHRISTO-CAFE-Data.xlsx'
    rowCounts = $exportResult.rowCounts
    files = @($fileEntries)
    unsyncedOfflineRecordsIncluded = $false
    offlineNote = 'Only records already synchronized to PostgreSQL are included. Browser IndexedDB queues are not read, cleared, or modified.'
  }
  $manifest | ConvertTo-Json -Depth 8 |
    Set-Content -LiteralPath (Join-Path $runDirectory 'manifest.json') -Encoding UTF8

  Write-Output "Backup completed: $runDirectory"
  Write-Output "PostgreSQL dump: $dumpPath"
  Write-Output "Excel workbook: $($exportResult.workbookPath)"
  Write-Output "CSV exports: $($exportResult.csvDirectory)"
} catch {
  try {
    New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
    Add-Content -LiteralPath (Join-Path $OutputDirectory 'backup-runner.log') `
      -Value "[$([DateTimeOffset]::UtcNow.ToString('o'))] $Reason backup failed: $($_.Exception.Message)"
  } catch {
    Write-Error "Could not write backup failure log: $($_.Exception.Message)"
  }
  throw
} finally {
  if ($null -eq $previousDatabaseUrl) {
    Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue
  } else {
    $env:DATABASE_URL = $previousDatabaseUrl
  }
  if ($null -eq $previousEnvironmentPath) {
    Remove-Item Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue
  } else {
    $env:CHRISTO_CAFE_ENV_FILE = $previousEnvironmentPath
  }
  if ($null -eq $previousPassword) {
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  } else {
    $env:PGPASSWORD = $previousPassword
  }
  if ($mutexAcquired) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
