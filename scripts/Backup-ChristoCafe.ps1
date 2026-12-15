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

  # Layout (V3):
  #   <backup folder>\Database\<run>\christo-cafe.dump + manifest.json   restorable database copies
  #   <backup folder>\Excel\CHRISTO-CAFE-YYYY-MM.xlsx                      one readable workbook per month
  $databaseDirectory = Join-Path $OutputDirectory 'Database'
  $excelDirectory = Join-Path $OutputDirectory 'Excel'
  New-Item -ItemType Directory -Force -Path $databaseDirectory | Out-Null
  New-Item -ItemType Directory -Force -Path $excelDirectory | Out-Null
  $stamp = $cairoNow.ToString('yyyyMMdd-HHmmss')
  $safeShiftId = if ($ShiftId) { $ShiftId -replace '[^A-Za-z0-9-]', '' } else { 'unknown' }
  $runName = switch ($Reason) {
    'SHIFT_OPEN' { "shift-open-$safeShiftId-$stamp" }
    'SHIFT_CLOSE' { "shift-close-$safeShiftId-$stamp" }
    'DAILY' { "daily-$($cairoNow.ToString('yyyyMMdd'))-$stamp" }
    default { "manual-$stamp" }
  }
  $runDirectory = Join-Path $databaseDirectory $runName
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

  $helperCandidates = @(
    $env:CHRISTO_CAFE_BACKUP_HELPER,
    (Join-Path $root 'apps\api\dist\reports\backup-cli.js'),
    (Join-Path $root 'app\dist\reports\backup-cli.js'),
    (Join-Path $root 'dist\reports\backup-cli.js'),
    (Join-Path $PSScriptRoot '..\app\dist\reports\backup-cli.js')
  )
  $helper = $helperCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
  # Until the application is rebuilt with the V3 helper, the database copy is still made;
  # only the row counts and the monthly Excel files are skipped.
  if (-not $helper) {
    Write-Warning 'The backup helper (dist\reports\backup-cli.js) is missing: rebuild the application. The database copy is made without row counts and the monthly Excel files are not updated.'
  }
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

  $rowCounts = $null
  if ($helper) {
    $countOutput = & $node $helper 'row-counts' 2>&1
    if ($LASTEXITCODE -ne 0) {
      throw "Could not count the database rows for the backup manifest: $($countOutput -join ' ')"
    }
    $rowCounts = (($countOutput | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json).rowCounts
  }

  $dumpFile = Get-Item -LiteralPath $dumpPath
  $manifest = [ordered]@{
    formatVersion = 2
    reason = $Reason
    shiftId = $ShiftId
    generatedAt = [DateTimeOffset]::UtcNow.ToString('o')
    cairoBusinessDate = $cairoDate
    timezone = 'Africa/Cairo'
    backupDirectory = (Resolve-Path -LiteralPath $runDirectory).Path
    dumpFormat = 'PostgreSQL custom format'
    rowCounts = $rowCounts
    files = @([ordered]@{ path = 'christo-cafe.dump'; bytes = $dumpFile.Length; sha256 = Get-FileSha256 $dumpPath })
  }
  $manifest | ConvertTo-Json -Depth 8 |
    Set-Content -LiteralPath (Join-Path $runDirectory 'manifest.json') -Encoding UTF8
  Write-Output "Database backup: $dumpPath"

  # Old database copies: keep everything from the last 14 days, then one per day for six
  # months, then one per month. Only folders this script created (with a manifest) are removed.
  $keepAllAfter = [DateTimeOffset]::UtcNow.AddDays(-14)
  $dailyAfter = [DateTimeOffset]::UtcNow.AddDays(-183)
  $runs = Get-ChildItem -LiteralPath $databaseDirectory -Directory | ForEach-Object {
    $runManifestPath = Join-Path $_.FullName 'manifest.json'
    if (-not (Test-Path -LiteralPath $runManifestPath -PathType Leaf)) { return }
    try { $runManifest = Get-Content -LiteralPath $runManifestPath -Raw | ConvertFrom-Json } catch { return }
    if (-not $runManifest.generatedAt -or [string]$runManifest.cairoBusinessDate -notmatch '^\d{4}-\d{2}-\d{2}$') { return }
    [pscustomobject]@{
      Path = $_.FullName
      GeneratedAt = [DateTimeOffset]::Parse([string]$runManifest.generatedAt, [Globalization.CultureInfo]::InvariantCulture)
      Day = [string]$runManifest.cairoBusinessDate
    }
  } | Where-Object { $_ } | Sort-Object GeneratedAt -Descending
  $seenGroups = @{}
  foreach ($run in $runs) {
    if ($run.Path -eq $runDirectory -or $run.GeneratedAt -ge $keepAllAfter) { continue }
    $group = if ($run.GeneratedAt -ge $dailyAfter) { "day:$($run.Day)" } else { "month:$($run.Day.Substring(0, 7))" }
    if ($seenGroups.ContainsKey($group)) {
      Remove-Item -LiteralPath $run.Path -Recurse -Force
    } else {
      $seenGroups[$group] = $true
    }
  }

  $workbooks = @()
  if ($helper) {
    $workbookOutput = & $node $helper 'workbooks' $excelDirectory 2>&1
    if ($LASTEXITCODE -ne 0) {
      throw "The database backup was saved, but the monthly Excel file could not be updated: $($workbookOutput -join ' ')"
    }
    $workbooks = @((($workbookOutput | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json).files)
    foreach ($workbook in $workbooks) { Write-Output "Monthly Excel file: $workbook" }
  }

  # Optional second copy (for example a USB drive or a synced folder): CHRISTO_CAFE_BACKUP_MIRROR_DIR.
  $mirrorLine = Get-Content -LiteralPath $environmentPath |
    Where-Object { $_ -match '^\s*CHRISTO_CAFE_BACKUP_MIRROR_DIR\s*=' } | Select-Object -Last 1
  $mirror = if ($mirrorLine) { ($mirrorLine -split '=', 2)[1].Trim().Trim('"', "'") } else { '' }
  if ($mirror) {
    if (Test-Path -LiteralPath $mirror -PathType Container) {
      $mirrorExcel = Join-Path $mirror 'Excel'
      $mirrorDatabase = Join-Path $mirror 'Database\latest'
      New-Item -ItemType Directory -Force -Path $mirrorExcel | Out-Null
      foreach ($workbook in $workbooks) { Copy-Item -LiteralPath $workbook -Destination $mirrorExcel -Force }
      if (Test-Path -LiteralPath $mirrorDatabase) { Remove-Item -LiteralPath $mirrorDatabase -Recurse -Force }
      New-Item -ItemType Directory -Force -Path $mirrorDatabase | Out-Null
      Copy-Item -Path (Join-Path $runDirectory '*') -Destination $mirrorDatabase -Force
      Write-Output "Second copy updated: $mirror"
    } else {
      Add-Content -LiteralPath (Join-Path $OutputDirectory 'backup-runner.log') `
        -Value "[$([DateTimeOffset]::UtcNow.ToString('o'))] Second copy skipped: $mirror is not available."
    }
  }

  Write-Output "Backup completed: $runDirectory"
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
