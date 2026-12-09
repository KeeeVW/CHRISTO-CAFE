param(
  [Parameter(Mandatory = $true)]
  [string]$BackupDirectory
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$backupDirectoryPath = [IO.Path]::GetFullPath($BackupDirectory)
$environmentPath = Join-Path $projectRoot '.env'
$serviceName = 'postgresql-x64-16'
$packageRoot = Join-Path $projectRoot 'release\CHRISTO-CAFE-Standalone-20261127'
$installerPath = Join-Path $packageRoot 'runtime\postgresql-16.15-5-windows-x64.exe'
$installerChecksumPath = Join-Path $packageRoot 'SHA256SUMS.txt'
$installRoot = Join-Path $env:ProgramFiles 'PostgreSQL\16'
$pgBin = Join-Path $installRoot 'bin'
$dataDirectory = Join-Path $installRoot 'data'
$localStateDirectory = Join-Path $env:LOCALAPPDATA 'ChristoCafe'
$adminPasswordPath = Join-Path $localStateDirectory 'postgres-superuser.secure'
$setupLogPath = Join-Path $localStateDirectory 'native-postgres-migration.log'
$installStartedAt = Get-Date
$postgresSuperPassword = $null

function Write-SetupLog([string]$Message) {
  Add-Content -LiteralPath $setupLogPath -Value "[$([DateTimeOffset]::Now.ToString('o'))] $Message"
}

function Test-IsAdministrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Format-ProcessArguments([string[]]$Values) {
  return (($Values | ForEach-Object {
    '"' + $_.Replace('"', '\"') + '"'
  }) -join ' ')
}

function Invoke-LocalProgram {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(Mandatory = $true)][string[]]$Arguments,
    [string]$StandardInputText,
    [string]$Password
  )

  $startInfo = [Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $FilePath
  $startInfo.Arguments = Format-ProcessArguments $Arguments
  $startInfo.UseShellExecute = $false
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.RedirectStandardInput = $null -ne $StandardInputText
  if ($Password) { $startInfo.EnvironmentVariables['PGPASSWORD'] = $Password }

  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $startInfo
  if (-not $process.Start()) { throw "Could not start $FilePath." }
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  if ($null -ne $StandardInputText) {
    $process.StandardInput.Write($StandardInputText)
    $process.StandardInput.Close()
  }
  $process.WaitForExit()
  return [pscustomobject]@{
    ExitCode = $process.ExitCode
    Stdout = $stdoutTask.GetAwaiter().GetResult()
    Stderr = $stderrTask.GetAwaiter().GetResult()
  }
}

function Get-ConnectionParts([string]$Url) {
  try {
    $uri = [Uri]::new($Url)
    if ($uri.Scheme -notin @('postgres', 'postgresql') -or
        $uri.Host -notin @('localhost', '127.0.0.1', '::1')) {
      throw 'non-local database URL'
    }
    $userInfo = $uri.UserInfo -split ':', 2
    if ($userInfo.Count -ne 2) { throw 'missing database role password' }
    $username = [Uri]::UnescapeDataString($userInfo[0])
    $password = [Uri]::UnescapeDataString($userInfo[1])
    $database = [Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart('/'))
    if ($username -cne 'christo' -or $database -cne 'christo_cafe' -or -not $password) {
      throw 'unexpected database or role'
    }
    return [pscustomobject]@{
      Uri = $uri
      Username = $username
      Password = $password
      Database = $database
    }
  } catch {
    throw 'Could not safely read the expected local PostgreSQL URL from .env.'
  }
}

function Get-CountQuery {
  return @'
SELECT 'Category',count(*) FROM "Category"
UNION ALL SELECT 'InventoryItem',count(*) FROM "InventoryItem"
UNION ALL SELECT 'Product',count(*) FROM "Product"
UNION ALL SELECT 'ReturnRecord',count(*) FROM "ReturnRecord"
UNION ALL SELECT 'Sale',count(*) FROM "Sale"
UNION ALL SELECT 'SaleLine',count(*) FROM "SaleLine"
UNION ALL SELECT 'Shift',count(*) FROM "Shift"
UNION ALL SELECT 'Supplier',count(*) FROM "Supplier"
UNION ALL SELECT 'User',count(*) FROM "User"
ORDER BY 1
'@
}

function Get-DatabaseCounts {
  param([string]$Username, [string]$Database, [string]$Password)
  $parameters = @{
    FilePath = Join-Path $pgBin 'psql.exe'
    Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
      '--username', $Username, '--dbname', $Database, '--no-psqlrc', '--tuples-only',
      '--no-align', '--field-separator', '|', '--command', (Get-CountQuery))
    Password = $Password
  }
  $result = Invoke-LocalProgram @parameters
  if ($result.ExitCode -ne 0) {
    throw 'Could not read record counts from the native database.'
  }
  $counts = @{}
  foreach ($line in ($result.Stdout -split '\r?\n')) {
    $parts = $line -split '\|', 2
    if ($parts.Count -eq 2) { $counts[$parts[0]] = [int64]$parts[1] }
  }
  return $counts
}

function Test-CountsMatch([hashtable]$Actual, [object]$Expected) {
  foreach ($property in $Expected.PSObject.Properties) {
    $key = $property.Name
    if (-not $Actual.ContainsKey($key) -or $Actual[$key] -ne [int64]$property.Value) {
      return $false
    }
  }
  return $true
}

function Clear-InstallerPasswordFromRecentLogs([string]$Password) {
  if (-not $Password) { return }
  $searchRoots = @(
    $env:TEMP,
    (Join-Path $env:SystemRoot 'Temp'),
    $installRoot,
    (Join-Path $env:ProgramData 'PostgreSQL')
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } |
    Select-Object -Unique
  foreach ($searchRoot in $searchRoots) {
    Get-ChildItem -LiteralPath $searchRoot -File -Recurse -ErrorAction SilentlyContinue |
      Where-Object {
        $_.LastWriteTime -ge $installStartedAt.AddMinutes(-1) -and
        $_.Length -le 10MB -and
        $_.Extension -in @('.log', '.txt', '.ini', '.cfg', '.xml', '.json')
      } |
      ForEach-Object {
        try {
          $content = [IO.File]::ReadAllText($_.FullName)
          if ($content.Contains($Password)) {
            [IO.File]::WriteAllText($_.FullName, $content.Replace($Password, '[REDACTED]'))
          }
        } catch { }
      }
  }
}

if (-not (Test-IsAdministrator)) {
  $currentShell = (Get-Process -Id $PID).Path
  $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath +
    '" -BackupDirectory "' + $backupDirectoryPath + '"'
  $elevated = Start-Process -FilePath $currentShell -Verb RunAs -Wait -PassThru -ArgumentList $arguments
  exit $elevated.ExitCode
}

try {
  Write-SetupLog 'Native PostgreSQL migration started.'
  if (-not (Test-Path -LiteralPath $environmentPath -PathType Leaf)) {
    throw "Application environment file is missing: $environmentPath"
  }
  $dumpPath = Join-Path $backupDirectoryPath 'christo-cafe.dump'
  $manifestPath = Join-Path $backupDirectoryPath 'manifest.json'
  if (-not (Test-Path -LiteralPath $dumpPath -PathType Leaf) -or
      -not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw 'The supplied backup must contain christo-cafe.dump and manifest.json.'
  }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $dumpHash = (Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256).Hash
  if ($manifest.database -ne 'christo_cafe' -or
      $manifest.serverVersion -ne '16.15' -or
      $manifest.sha256 -ne $dumpHash -or
      -not $manifest.archiveListVerified) {
    throw 'The live database backup manifest, server version, or SHA-256 verification did not match.'
  }
  Write-SetupLog 'Verified live database dump hash and manifest.'

  $environmentLines = Get-Content -LiteralPath $environmentPath
  $databaseLine = $environmentLines |
    Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
    Select-Object -Last 1
  if (-not $databaseLine) { throw 'DATABASE_URL is missing from .env.' }
  $sourceUrl = ($databaseLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
  $database = Get-ConnectionParts $sourceUrl
  $nativeUriBuilder = [UriBuilder]::new($database.Uri)
  $nativeUriBuilder.Host = '127.0.0.1'
  $nativeUriBuilder.Port = 5432
  $nativeUrl = $nativeUriBuilder.Uri.AbsoluteUri
  $nativeDatabase = Get-ConnectionParts $nativeUrl
  if ($nativeDatabase.Password -cne $database.Password -or
      $nativeDatabase.Username -cne $database.Username -or
      $nativeDatabase.Database -cne $database.Database) {
    throw 'The native connection would change the existing database credentials or database name.'
  }
  Write-SetupLog 'Confirmed that the existing application role, password, and database name will be preserved.'

  $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
  if (-not $service) {
    $installationEntries = @()
    foreach ($registryPath in @(
        'HKLM:\SOFTWARE\PostgreSQL\Installations',
        'HKLM:\SOFTWARE\WOW6432Node\PostgreSQL\Installations'
      )) {
      if (Test-Path -LiteralPath $registryPath) {
        $installationEntries += @(Get-ChildItem -LiteralPath $registryPath -ErrorAction SilentlyContinue)
      }
    }
    if ($installationEntries.Count -gt 0) {
      throw 'A PostgreSQL installation is registered but its service is missing. No duplicate installation was attempted.'
    }
    $listener = Get-NetTCPConnection -State Listen -LocalPort 5432 -ErrorAction SilentlyContinue |
      Select-Object -First 1
    if ($listener) {
      throw "Port 5432 is already occupied by PID $($listener.OwningProcess). No PostgreSQL installation was attempted."
    }
    if (Test-Path -LiteralPath $installRoot) {
      throw "The PostgreSQL installation path already exists: $installRoot. No existing files were changed."
    }
  }

  if (-not (Test-Path -LiteralPath $localStateDirectory -PathType Container)) {
    New-Item -ItemType Directory -Path $localStateDirectory -Force | Out-Null
  }
  if (Test-Path -LiteralPath $adminPasswordPath -PathType Leaf) {
    $encryptedPassword = [IO.File]::ReadAllText($adminPasswordPath).Trim()
    $securePassword = ConvertTo-SecureString $encryptedPassword
    $postgresSuperPassword = [Net.NetworkCredential]::new('', $securePassword).Password
  } else {
    $randomBytes = [byte[]]::new(48)
    do {
      [Security.Cryptography.RandomNumberGenerator]::Fill($randomBytes)
      $postgresSuperPassword = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    } while ($postgresSuperPassword -notmatch '[A-Z]' -or
      $postgresSuperPassword -notmatch '[a-z]' -or
      $postgresSuperPassword -notmatch '[0-9]' -or
      $postgresSuperPassword -notmatch '[-_]')
    $securePassword = ConvertTo-SecureString $postgresSuperPassword -AsPlainText -Force
    ConvertFrom-SecureString $securePassword |
      Set-Content -LiteralPath $adminPasswordPath -Encoding ascii
  }

  if (-not $service) {
    if (-not (Test-Path -LiteralPath $installerPath -PathType Leaf)) {
      throw "Offline PostgreSQL 16.15 installer is missing: $installerPath"
    }
    $checksumLine = Get-Content -LiteralPath $installerChecksumPath |
      Where-Object { $_ -match 'postgresql-16\.15-5-windows-x64\.exe$' } |
      Select-Object -Last 1
    if (-not $checksumLine) { throw 'The PostgreSQL installer is missing from the package checksum manifest.' }
    $expectedInstallerHash = ($checksumLine -split '\s+', 2)[0]
    $actualInstallerHash = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualInstallerHash -ne $expectedInstallerHash.ToLowerInvariant()) {
      throw 'The PostgreSQL installer checksum did not match the package manifest.'
    }

    $installStartedAt = Get-Date
    $installerArguments = @(
      '--mode', 'unattended',
      '--unattendedmodeui', 'none',
      '--prefix', $installRoot,
      '--datadir', $dataDirectory,
      '--serverport', '5432',
      '--servicename', $serviceName,
      '--superaccount', 'postgres',
      '--superpassword', $postgresSuperPassword,
      '--serviceaccount', 'postgres',
      '--servicepassword', $postgresSuperPassword,
      '--enable-components', 'server,commandlinetools'
    )
    $installerInfo = [Diagnostics.ProcessStartInfo]::new()
    $installerInfo.FileName = $installerPath
    $installerInfo.Arguments = Format-ProcessArguments $installerArguments
    $installerInfo.UseShellExecute = $false
    $installerInfo.CreateNoWindow = $true
    $installerInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $installer = [Diagnostics.Process]::Start($installerInfo)
    if (-not $installer) { throw 'Could not start the offline PostgreSQL installer.' }
    $installer.WaitForExit()
    if ($installer.ExitCode -ne 0) {
      throw "The offline PostgreSQL installer exited with code $($installer.ExitCode). No Docker data was changed."
    }

    $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if (-not $service) { throw "PostgreSQL installation completed without service '$serviceName'." }
    Write-SetupLog 'Offline PostgreSQL installer registered the Windows service.'
  } elseif (-not (Test-Path -LiteralPath $adminPasswordPath -PathType Leaf)) {
    throw 'A PostgreSQL service already exists, but its administrator password is not available to this setup. No service settings or data were changed.'
  }

  Set-Service -Name $serviceName -StartupType Automatic
  if ((Get-Service -Name $serviceName).Status -ne 'Running') {
    Start-Service -Name $serviceName
  }
  $serviceDeadline = (Get-Date).AddSeconds(90)
  $pgIsReady = Join-Path $pgBin 'pg_isready.exe'
  $serverReady = $false
  do {
    $service = Get-Service -Name $serviceName
    if ($service.Status -eq 'Running') {
      & $pgIsReady --host 127.0.0.1 --port 5432 --username postgres --dbname postgres *> $null
      if ($LASTEXITCODE -eq 0) {
        $serverReady = $true
        break
      }
    }
    Start-Sleep -Seconds 2
  } while ((Get-Date) -lt $serviceDeadline)
  if (-not $serverReady) { throw 'Native PostgreSQL did not become ready to accept local connections.' }
  Write-SetupLog 'Native PostgreSQL service is running and accepting local connections.'

  $psql = Join-Path $pgBin 'psql.exe'
  $roleQuery = "SELECT 1 FROM pg_roles WHERE rolname = 'christo';"
  $roleParameters = @{
    FilePath = $psql
    Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
      '--username', 'postgres', '--dbname', 'postgres', '--no-psqlrc',
      '--tuples-only', '--no-align', '--command', $roleQuery)
    Password = $postgresSuperPassword
  }
  $existingRole = Invoke-LocalProgram @roleParameters
  if ($existingRole.ExitCode -ne 0) {
    throw 'Could not authenticate to the native PostgreSQL administrator account.'
  }
  Write-SetupLog 'Authenticated to the native PostgreSQL administrator account.'
  if ($existingRole.Stdout.Trim() -ne '1') {
    $safePassword = $database.Password.Replace("'", "''")
    $createRoleSql = 'CREATE ROLE "christo" WITH LOGIN SUPERUSER PASSWORD ''' +
      $safePassword + ''';' + [Environment]::NewLine
    $createRoleParameters = @{
      FilePath = $psql
      Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
        '--username', 'postgres', '--dbname', 'postgres', '--no-psqlrc',
        '--set', 'ON_ERROR_STOP=1')
      StandardInputText = $createRoleSql
      Password = $postgresSuperPassword
    }
    $createRole = Invoke-LocalProgram @createRoleParameters
    if ($createRole.ExitCode -ne 0) {
      $safeError = $createRole.Stderr.Replace($database.Password, '[REDACTED]')
      Write-SetupLog "Application role creation failed: $($safeError.Trim())"
      throw "Could not create the existing application database role (psql exit $($createRole.ExitCode))."
    }
    Write-SetupLog 'Created the existing application database role without changing its password.'
  }

  $appLoginParameters = @{
    FilePath = $psql
    Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
      '--username', 'christo', '--dbname', 'postgres', '--no-psqlrc',
      '--tuples-only', '--no-align', '--command', 'SELECT 1;')
    Password = $database.Password
  }
  $appLogin = Invoke-LocalProgram @appLoginParameters
  if ($appLogin.ExitCode -ne 0 -or $appLogin.Stdout.Trim() -ne '1') {
    throw 'The existing application database credential could not authenticate to native PostgreSQL.'
  }
  Write-SetupLog 'Verified the application database credential against native PostgreSQL.'

  $restoreListParameters = @{
    FilePath = Join-Path $pgBin 'pg_restore.exe'
    Arguments = @('--list', $dumpPath)
  }
  $restoreList = Invoke-LocalProgram @restoreListParameters
  if ($restoreList.ExitCode -ne 0 -or $restoreList.Stdout -notmatch 'TABLE DATA') {
    throw 'The live PostgreSQL dump failed native pg_restore archive validation.'
  }
  Write-SetupLog 'Validated the live database archive with native pg_restore.'

  $databaseQuery = "SELECT 1 FROM pg_database WHERE datname = 'christo_cafe';"
  $databaseCheckParameters = @{
    FilePath = $psql
    Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
      '--username', 'postgres', '--dbname', 'postgres', '--no-psqlrc',
      '--tuples-only', '--no-align', '--command', $databaseQuery)
    Password = $postgresSuperPassword
  }
  $existingDatabase = Invoke-LocalProgram @databaseCheckParameters
  if ($existingDatabase.ExitCode -ne 0) {
    throw 'Could not inspect the native PostgreSQL database catalog.'
  }

  if ($existingDatabase.Stdout.Trim() -eq '1') {
    $existingCounts = Get-DatabaseCounts -Username 'christo' -Database 'christo_cafe' -Password $database.Password
    if (-not (Test-CountsMatch -Actual $existingCounts -Expected $manifest.rowCounts)) {
      throw 'The native database exists and its record counts do not match the verified backup. No table or record was overwritten.'
    }
    Write-Host 'The native database already matches the verified backup; restore skipped.'
    Write-SetupLog 'Native target database already matches the verified backup; restore skipped.'
  } else {
    $createDatabaseParameters = @{
      FilePath = $psql
      Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
        '--username', 'postgres', '--dbname', 'postgres', '--no-psqlrc',
        '--set', 'ON_ERROR_STOP=1')
      StandardInputText = 'CREATE DATABASE "christo_cafe" OWNER "christo";'
      Password = $postgresSuperPassword
    }
    $createDatabase = Invoke-LocalProgram @createDatabaseParameters
    if ($createDatabase.ExitCode -ne 0) {
      throw 'Could not create the native CHRISTO CAFE database.'
    }

    $restoreParameters = @{
      FilePath = Join-Path $pgBin 'pg_restore.exe'
      Arguments = @('--no-password', '--exit-on-error', '--single-transaction',
        '--host', '127.0.0.1', '--port', '5432', '--username', 'christo',
        '--dbname', 'christo_cafe', $dumpPath)
      Password = $database.Password
    }
    $restore = Invoke-LocalProgram @restoreParameters
    if ($restore.ExitCode -ne 0) {
      throw 'The verified backup could not be restored into the native database. No Docker database was changed.'
    }
    Write-SetupLog 'Restored the verified business database to native PostgreSQL.'
  }

  $restoredCounts = Get-DatabaseCounts -Username 'christo' -Database 'christo_cafe' -Password $database.Password
  if (-not (Test-CountsMatch -Actual $restoredCounts -Expected $manifest.rowCounts)) {
    throw 'Native database record counts did not match the verified live database backup.'
  }
  Write-SetupLog 'Verified the native business-table row counts against the live backup.'

  $oldDatabaseUrl = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
  $oldEnvironmentFile = [Environment]::GetEnvironmentVariable('CHRISTO_CAFE_ENV_FILE', 'Process')
  try {
    $env:DATABASE_URL = $nativeUrl
    $env:CHRISTO_CAFE_ENV_FILE = $environmentPath
    Push-Location $projectRoot
    try {
      $nodePath = Join-Path $packageRoot 'runtime\node.exe'
      $prismaCli = Join-Path $projectRoot 'apps\api\node_modules\prisma\build\index.js'
      $prismaSchema = Join-Path $projectRoot 'apps\api\prisma\schema.prisma'
      if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf) -or
          -not (Test-Path -LiteralPath $prismaCli -PathType Leaf) -or
          -not (Test-Path -LiteralPath $prismaSchema -PathType Leaf)) {
        throw 'The local Node.js runtime or Prisma migration files are missing.'
      }
      & $nodePath $prismaCli migrate deploy --schema $prismaSchema
      if ($LASTEXITCODE -ne 0) { throw 'Prisma migrate deploy failed against the restored native database.' }
      Write-SetupLog 'Applied pending Prisma migrations to native PostgreSQL.'
    } finally {
      Pop-Location
    }
  } finally {
    if ($null -eq $oldDatabaseUrl) {
      Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue
    } else { $env:DATABASE_URL = $oldDatabaseUrl }
    if ($null -eq $oldEnvironmentFile) {
      Remove-Item Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue
    } else { $env:CHRISTO_CAFE_ENV_FILE = $oldEnvironmentFile }
  }

  $newEnvironmentLines = @($environmentLines | ForEach-Object {
    if ($_ -match '^\s*DATABASE_URL\s*=') {
      $prefix = ($_.Split('=', 2)[0]).TrimEnd()
      "$prefix=$nativeUrl"
    } else { $_ }
  })
  [IO.File]::WriteAllLines($environmentPath, $newEnvironmentLines, [Text.UTF8Encoding]::new($false))
  $savedLine = Get-Content -LiteralPath $environmentPath |
    Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } |
    Select-Object -Last 1
  $savedUrl = ($savedLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
  $savedDatabase = Get-ConnectionParts $savedUrl
  if ($savedDatabase.Uri.Host -ne '127.0.0.1' -or
      $savedDatabase.Uri.Port -ne 5432 -or
      $savedDatabase.Password -cne $database.Password) {
    throw 'The saved local DATABASE_URL did not preserve the existing credential and native endpoint.'
  }
  Write-SetupLog 'Updated the project DATABASE_URL to native loopback PostgreSQL.'

  $migrationCheckParameters = @{
    FilePath = $psql
    Arguments = @('--no-password', '--host', '127.0.0.1', '--port', '5432',
      '--username', 'christo', '--dbname', 'christo_cafe', '--no-psqlrc',
      '--tuples-only', '--no-align', '--command',
      "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='Shift' AND column_name='openingCashMinor';")
    Password = $database.Password
  }
  $migrationCheck = Invoke-LocalProgram @migrationCheckParameters
  if ($migrationCheck.ExitCode -ne 0 -or $migrationCheck.Stdout.Trim() -ne '1') {
    throw 'The shift-opening-cash schema migration did not pass verification.'
  }
  Write-SetupLog 'Verified the shift-opening-cash migration.'

  Write-Host "Native PostgreSQL is installed and set to start automatically: $serviceName."
  Write-Host "The verified live database was restored to 127.0.0.1:5432/$($database.Database)."
  Write-Host "All $($manifest.rowCounts.PSObject.Properties.Count) backup row counts match the native database."
  Write-Host 'The existing application database role and password were preserved.'
  Write-Host "The postgres administrator password is DPAPI-encrypted at $adminPasswordPath."
  Write-Host 'The project .env now connects to native localhost PostgreSQL.'
  Write-SetupLog 'Native PostgreSQL migration completed successfully.'
} catch {
  try { Write-SetupLog "Native PostgreSQL migration stopped: $($_.Exception.Message)" } catch { }
  Write-Error $_.Exception.Message
  exit 1
} finally {
  Clear-InstallerPasswordFromRecentLogs $postgresSuperPassword
  $postgresSuperPassword = $null
}
