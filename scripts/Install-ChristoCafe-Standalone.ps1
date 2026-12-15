$ErrorActionPreference = 'Stop'
$packageRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$installRoot = 'C:\CHRISTO-CAFE'
$programDataRoot = Join-Path $env:ProgramData 'CHRISTO-CAFE'
$logDirectory = Join-Path $programDataRoot 'logs'
$logPath = Join-Path $logDirectory 'install.log'
$environmentVariableNames = @(
  'PGPASSWORD',
  'CHRISTO_CAFE_ENV_FILE',
  'DATABASE_URL',
  'API_HOST',
  'API_PORT',
  'WEB_ORIGIN',
  'BOOTSTRAP_ADMIN_PASSWORD',
  'BOOTSTRAP_MORNING_PASSWORD',
  'BOOTSTRAP_NIGHT_PASSWORD'
)
$previousEnvironmentVariables = @{}
foreach ($name in $environmentVariableNames) {
  $previousEnvironmentVariables[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

function Show-InstallError([string]$Message) {
  if (Test-Path -LiteralPath $logDirectory) {
    Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] $Message" -ErrorAction Continue
  }
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.MessageBox]::Show(
      $Message,
      'CHRISTO CAFE installation failed',
      [Windows.Forms.MessageBoxButtons]::OK,
      [Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  } catch {
    Write-Error $Message
  }
}

function Convert-SecureStringToPlainText([Security.SecureString]$Value) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
}

function Read-ConfirmedPassword([string]$Label, [int]$MinimumLength = 12) {
  # Asks again (instead of stopping the installation) when the entries are too short or differ.
  while ($true) {
    $first = Read-Host "$Label ($MinimumLength characters minimum)" -AsSecureString
    $second = Read-Host "Confirm $Label" -AsSecureString
    $firstText = Convert-SecureStringToPlainText $first
    $secondText = Convert-SecureStringToPlainText $second
    if ($firstText.Length -lt $MinimumLength) {
      Write-Host "Too short: use at least $MinimumLength characters. Try again." -ForegroundColor Yellow
    } elseif ($firstText -cne $secondText) {
      Write-Host 'The two entries did not match. Try again.' -ForegroundColor Yellow
    } else {
      return $firstText
    }
  }
}

function Test-IsAdministrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-LocalPortAvailable([int]$Port) {
  $listener = $null
  try {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) { $listener.Stop() }
  }
}

function Get-PortOwnerDescription([int]$Port) {
  $connection = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $connection) { return 'The owner could not be identified.' }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" `
    -ErrorAction SilentlyContinue
  if (-not $process) { return "PID $($connection.OwningProcess); command line unavailable." }
  return "PID $($process.ProcessId); command line: $($process.CommandLine)"
}

function Set-PrivateDirectoryPermissions([string]$Path) {
  $acl = Get-Acl -LiteralPath $Path
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) {
    [void]$acl.RemoveAccessRuleSpecific($rule)
  }
  $identities = @(
    'S-1-5-18',
    'S-1-5-32-544',
    [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  )
  foreach ($identity in $identities | Select-Object -Unique) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
      $identity,
      [Security.AccessControl.FileSystemRights]::FullControl,
      [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
        [Security.AccessControl.InheritanceFlags]::ObjectInherit,
      [Security.AccessControl.PropagationFlags]::None,
      [Security.AccessControl.AccessControlType]::Allow
    )
    [void]$acl.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $Path -AclObject $acl
}

try {
  if (-not (Test-IsAdministrator)) {
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $elevatedInstall = Start-Process -FilePath $powershell -Verb RunAs -Wait -PassThru -ArgumentList @(
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', "`"$PSCommandPath`""
    )
    exit $elevatedInstall.ExitCode
  }

  if (-not (Test-Path -LiteralPath (Join-Path $packageRoot 'runtime\node.exe') -PathType Leaf) -or
      -not (Test-Path -LiteralPath (Join-Path $packageRoot 'app\dist\main.js') -PathType Leaf) -or
      -not (Test-Path -LiteralPath (Join-Path $packageRoot 'runtime\postgresql-16.15-5-windows-x64.exe') -PathType Leaf)) {
    throw 'The standalone package is incomplete. Recreate it from the project package script.'
  }

  $sourceRoot = [IO.Path]::GetPathRoot($packageRoot)
  $sourceDrive = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID = '$($sourceRoot.TrimEnd('\'))'" -ErrorAction SilentlyContinue
  if ($sourceDrive -and $sourceDrive.DriveType -eq 2) {
    if (Test-Path -LiteralPath $installRoot) {
      throw "$installRoot already exists. The installer will not overwrite it. Review that folder before continuing."
    }
    New-Item -ItemType Directory -Path $installRoot -Force | Out-Null
    & robocopy $packageRoot $installRoot /E /COPY:DAT /DCOPY:DAT /R:2 /W:2 | Out-Null
    if ($LASTEXITCODE -gt 7) { throw "Could not copy the deployment package to $installRoot." }
    $packageRoot = $installRoot
  } elseif ($packageRoot -ne [IO.Path]::GetFullPath($installRoot)) {
    throw "Run this installer from $installRoot, not from $packageRoot. Copy the full deployment folder there first."
  }

  $drive = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID = 'C:'" -ErrorAction Stop
  if ($drive.DriveType -ne 3) { throw 'The application must be installed on a fixed local drive.' }
  if (Test-Path -LiteralPath $programDataRoot) {
    throw "Existing CHRISTO CAFE application data was detected at $programDataRoot. It was not changed."
  }
  if (-not (Test-LocalPortAvailable 3100)) {
    throw "Local port 3100 is already in use. $((Get-PortOwnerDescription 3100)) Stop or reconfigure its owner before installing CHRISTO CAFE."
  }
  if (-not (Test-LocalPortAvailable 5432)) {
    throw "Local port 5432 is already in use. $((Get-PortOwnerDescription 5432)) To protect any existing database, automatic PostgreSQL setup stopped."
  }
  if (Test-Path -LiteralPath 'C:\Program Files\PostgreSQL\16') {
    throw 'The default PostgreSQL 16 installation folder already exists. To protect any existing database files, automatic setup stopped.'
  }

  $postgresInstallations = @()
  foreach ($registryPath in @(
      'HKLM:\SOFTWARE\PostgreSQL\Installations',
      'HKLM:\SOFTWARE\WOW6432Node\PostgreSQL\Installations'
    )) {
    if (Test-Path -LiteralPath $registryPath) {
      $postgresInstallations += @(Get-ChildItem -LiteralPath $registryPath -ErrorAction SilentlyContinue)
    }
  }
  $postgresServices = @(Get-Service -ErrorAction SilentlyContinue | Where-Object Name -Match '^postgresql')
  if ($postgresInstallations.Count -gt 0 -or $postgresServices.Count -gt 0) {
    $names = @($postgresServices | ForEach-Object Name) -join ', '
    if (-not $names) { $names = 'an existing PostgreSQL installation' }
    throw "PostgreSQL is already installed ($names). To protect existing databases, automatic setup stopped without changing it."
  }

  New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
  Set-PrivateDirectoryPermissions $programDataRoot
  Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] Starting standalone installation."
  Write-Host ''
  Write-Host 'Choose a password for the database administrator (postgres).' -ForegroundColor Cyan
  Write-Host 'Write it down and keep it safe: it is needed only to check or restore backups.'
  $postgresPasswordText = $null
  while (-not $postgresPasswordText) {
    $candidate = Read-ConfirmedPassword 'Database (postgres) password' 8
    if ($candidate -match '["\s\\]') {
      Write-Host 'Do not use spaces, \ or " in this password.' -ForegroundColor Yellow
    } else {
      $postgresPasswordText = $candidate
    }
  }
  Write-Host 'Installing the database (PostgreSQL 16). This takes a few minutes; do not close this window...' -ForegroundColor Cyan
  $postgresInstaller = Join-Path $packageRoot 'runtime\postgresql-16.15-5-windows-x64.exe'
  $installerProcess = Start-Process -FilePath $postgresInstaller -Wait -PassThru -ArgumentList @(
    '--mode', 'unattended',
    '--unattendedmodeui', 'minimal',
    '--superpassword', "`"$postgresPasswordText`"",
    '--serverport', '5432',
    '--servicename', 'postgresql-x64-16',
    '--prefix', "`"$(Join-Path $env:ProgramFiles 'PostgreSQL\16')`"",
    '--datadir', "`"$(Join-Path $env:ProgramFiles 'PostgreSQL\16\data')`"",
    '--disable-components', 'pgAdmin,stackbuilder'
  )
  if ($installerProcess.ExitCode -ne 0) {
    throw "The PostgreSQL installer exited with code $($installerProcess.ExitCode). Its log is %TEMP%\install-postgresql.log (also look for bitrock_installer*.log in %TEMP%)."
  }

  $postgresServiceName = 'postgresql-x64-16'
  $postgresService = Get-Service -Name $postgresServiceName -ErrorAction SilentlyContinue
  if (-not $postgresService) {
    throw "The PostgreSQL 16 service '$postgresServiceName' was not found. In the installer, install PostgreSQL Server with its default service name."
  }
  Set-Service -Name $postgresServiceName -StartupType Automatic
  if ((Get-Service -Name $postgresServiceName).Status -ne 'Running') {
    Start-Service -Name $postgresServiceName
  }

  $postgresBin = Join-Path $env:ProgramFiles 'PostgreSQL\16\bin'
  foreach ($toolName in @('psql.exe', 'pg_isready.exe', 'pg_dump.exe', 'pg_restore.exe')) {
    $toolPath = Join-Path $postgresBin $toolName
    if (-not (Test-Path -LiteralPath $toolPath -PathType Leaf)) {
      throw "PostgreSQL command-line tool was not found: $toolPath. Select Command Line Tools in the PostgreSQL installer."
    }
  }
  $psql = Join-Path $postgresBin 'psql.exe'
  $deadline = (Get-Date).AddSeconds(90)
  do {
    $postgresService = Get-Service -Name $postgresServiceName
    if ($postgresService.Status -eq 'Running') { break }
    Start-Sleep -Seconds 2
  } while ((Get-Date) -lt $deadline)
  if ((Get-Service -Name $postgresServiceName).Status -ne 'Running') {
    throw 'The local PostgreSQL service did not start.'
  }

  $env:PGPASSWORD = $postgresPasswordText
  $psqlArguments = @('-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1')
  & $psql @psqlArguments -tA -c 'SELECT 1'
  if ($LASTEXITCODE -ne 0) { throw 'Could not authenticate to the new local PostgreSQL service. No application database was created.' }

  $databaseExists = (& $psql @psqlArguments -tA -c "SELECT 1 FROM pg_database WHERE datname = 'christo_cafe'").Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Could not check the local PostgreSQL database list.' }
  $roleExists = (& $psql @psqlArguments -tA -c "SELECT 1 FROM pg_roles WHERE rolname = 'christo'").Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Could not check the local PostgreSQL role list.' }
  if ($databaseExists -or $roleExists) {
    throw 'The database christo_cafe or role christo already exists. Setup stopped without overwriting it.'
  }

  Write-Host ''
  Write-Host 'Now choose the passwords for signing in to CHRISTO CAFE.' -ForegroundColor Cyan
  Write-Host 'Accounts: admin (administrator), morning and night (cashiers).'
  $adminPassword = Read-ConfirmedPassword 'Password for admin'
  $morningPassword = Read-ConfirmedPassword 'Password for morning'
  $nightPassword = Read-ConfirmedPassword 'Password for night'
  $randomBytes = New-Object byte[] 32
  $randomGenerator = [Security.Cryptography.RandomNumberGenerator]::Create()
  $randomGenerator.GetBytes($randomBytes)
  $randomGenerator.Dispose()
  $applicationPassword = [BitConverter]::ToString($randomBytes).Replace('-', '').ToLowerInvariant()
  "CREATE ROLE christo LOGIN PASSWORD '$applicationPassword';" | & $psql @psqlArguments
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the application database role.' }
  'CREATE DATABASE christo_cafe OWNER christo;' | & $psql @psqlArguments
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the application database. The existing PostgreSQL service and role were preserved.' }

  $apiPort = 3100
  $databaseUrl = "postgresql://christo:$applicationPassword@127.0.0.1:5432/christo_cafe?schema=public"
  $environmentPath = Join-Path $programDataRoot '.env'
  $environment = @"
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=$apiPort
WEB_ORIGIN=http://localhost:5800
DATABASE_URL=$databaseUrl
CHRISTO_CAFE_INSTALL_ROOT=$packageRoot
CHRISTO_CAFE_BACKUP_DIR=C:\CHRISTO-CAFE-Backups
SESSION_TTL_HOURS=12
COOKIE_SECURE=false
"@
  [IO.File]::WriteAllText($environmentPath, $environment + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
  Set-PrivateDirectoryPermissions $programDataRoot
  $installState = [ordered]@{
    installRoot = $packageRoot
    environmentPath = $environmentPath
    postgresServiceName = $postgresServiceName
    postgresPort = 5432
    apiPort = $apiPort
    backupDirectory = 'C:\CHRISTO-CAFE-Backups'
    installedAt = (Get-Date).ToString('o')
  }
  $installState | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $programDataRoot 'install.json') -Encoding UTF8

  $env:CHRISTO_CAFE_ENV_FILE = $environmentPath
  $env:DATABASE_URL = $databaseUrl
  $node = Join-Path $packageRoot 'runtime\node.exe'
  $env:CHECKPOINT_DISABLE = '1'  # no Prisma update check over the internet
  $prismaCli = Join-Path $packageRoot 'app\node_modules\prisma\build\index.js'
  $schema = Join-Path $packageRoot 'app\prisma\schema.prisma'
  & $node $prismaCli migrate deploy --schema $schema
  if ($LASTEXITCODE -ne 0) { throw 'Database migrations failed. No database reset or drop was attempted.' }

  $env:BOOTSTRAP_ADMIN_PASSWORD = $adminPassword
  $env:BOOTSTRAP_MORNING_PASSWORD = $morningPassword
  $env:BOOTSTRAP_NIGHT_PASSWORD = $nightPassword
  $bootstrap = Join-Path $packageRoot 'app\dist\scripts\bootstrap-admin.js'
  & $node $bootstrap
  if ($LASTEXITCODE -ne 0) { throw 'Initial account creation failed. Existing records were not reset.' }

  # Products and prices from the development computer (export-products-for-cafe.bat
  # puts them in <package>\transfer\products.json). Nothing else is copied.
  $catalogFile = Join-Path $packageRoot 'transfer\products.json'
  if (Test-Path -LiteralPath $catalogFile -PathType Leaf) {
    Push-Location (Join-Path $packageRoot 'app')
    try {
      $catalogOutput = & $node (Join-Path $packageRoot 'app\scripts\catalog-transfer.cjs') import $catalogFile 2>&1
      if ($LASTEXITCODE -ne 0) { throw "The accounts were created, but the products could not be added: $($catalogOutput -join ' ')" }
    } finally {
      Pop-Location
    }
    $catalogCounts = ($catalogOutput | Where-Object { "$_" -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
    Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] Products imported: $($catalogCounts.products) in $($catalogCounts.categories) categories."
    Write-Host "Products added: $($catalogCounts.products) in $($catalogCounts.categories) categories." -ForegroundColor Green
  } else {
    Write-Host 'No products file (transfer\products.json) was found: the menu starts empty.' -ForegroundColor Yellow
  }
  Remove-Item Env:\BOOTSTRAP_ADMIN_PASSWORD, Env:\BOOTSTRAP_MORNING_PASSWORD, Env:\BOOTSTRAP_NIGHT_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:\PGPASSWORD, Env:\DATABASE_URL, Env:\CHRISTO_CAFE_ENV_FILE -ErrorAction SilentlyContinue
  $adminPassword = $null
  $morningPassword = $null
  $nightPassword = $null
  $applicationPassword = $null
  $postgresPasswordText = $null

  New-Item -ItemType Directory -Path 'C:\CHRISTO-CAFE-Backups' -Force | Out-Null
  # Desktop shortcuts plus the Windows Startup shortcut (opens the system at sign-in).
  & (Join-Path $packageRoot 'scripts\Create-ChristoCafeDesktopShortcut.ps1')
  Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] Standalone installation completed."
  # Open the Desktop shortcut through Explorer so the servers run as the normal
  # (non-administrator) Windows user, exactly as they will after every restart;
  # otherwise the Stop shortcut could not stop them later.
  $desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CHRISTO CAFE.lnk'
  Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList "`"$desktopShortcut`"" -ErrorAction Stop
  Write-Host ''
  Write-Host 'Installation completed. CHRISTO CAFE is opening now.' -ForegroundColor Green
  Write-Host 'From now on it opens by itself when Windows starts, or from the CHRISTO CAFE shortcut on the Desktop.'
  Read-Host 'Press Enter to close this window'
} catch {
  Show-InstallError $_.Exception.Message
  exit 1
} finally {
  foreach ($name in $environmentVariableNames) {
    $value = $previousEnvironmentVariables[$name]
    if ($null -eq $value) {
      Remove-Item "Env:\$name" -ErrorAction SilentlyContinue
    } else {
      [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
  }
}
