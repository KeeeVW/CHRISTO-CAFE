# CHRISTO CAFE Windows Installation

## Supported deployment

The standalone package targets 64-bit Windows 10 or Windows 11 and installs:

- Node.js 24.19.0, bundled with the application.
- PostgreSQL 16.15, installed as the automatic Windows service `postgresql-x64-16`.
- The existing API, web frontend, and Prisma migrations.

The target computer needs local NTFS storage, Administrator rights for the first installation, and Google Chrome (or another installed browser for manual access). No network connection is needed to install or run a complete standalone package. Printer drivers are installed separately; see [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md).

## Prepare the deployment folder

On the build computer, create a package after installing the project's pinned dependencies and collecting the PostgreSQL installer and Node.js license locally:

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm db:generate
.\scripts\New-ChristoCafePackage.ps1 `
  -OutputDirectory .\release `
  -PackageName CHRISTO-CAFE-Standalone `
  -NodeExecutablePath 'C:\Program Files\nodejs\node.exe' `
  -PostgresInstallerPath .\release\CHRISTO-CAFE-Standalone\runtime\postgresql-16.15-5-windows-x64.exe `
  -NodeLicensePath .\release\CHRISTO-CAFE-Standalone\runtime\LICENSE-node.txt
```

The PostgreSQL installer, Node.js executable, and Node.js license are local inputs. Package creation does not download them. It also requires the repository's already-restored dependencies. Verify the generated `SHA256SUMS.txt`, then copy the entire `CHRISTO-CAFE-Standalone` folder to removable media.

Do not include `.env`, the source database directory, database dumps, or business-data exports in the application package.

## First installation

1. Copy the package folder's contents directly into `C:\CHRISTO-CAFE`. Do not merge it with an existing installation or run it from removable media.
2. Run `Install-ChristoCafe.bat` (or `start.bat` for first-run installation) and approve the Windows elevation prompt.
3. In the bundled PostgreSQL installer, install PostgreSQL Server and Command Line Tools to `C:\Program Files\PostgreSQL\16`, with service name `postgresql-x64-16` and port `5432`. Choose and retain a strong PostgreSQL administrator password.
4. Enter the PostgreSQL password when prompted. Set and confirm strong, unique passwords for `admin`, `morning`, and `night` when prompted.
5. Wait for the installer to report success. It creates the local database, applies the existing migrations, initializes the accounts, and creates a desktop shortcut. PostgreSQL is configured to start automatically with Windows.
6. If migrating existing business data, copy a verified backup to the computer and follow the restore steps in [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md) before the first normal login.

The installer intentionally stops if an existing PostgreSQL installation, service, database, application data folder, or conflicting port is detected. It does not overwrite or delete those resources.

## Daily operation

- Start or open the app: run `start.bat` or the desktop shortcut.
- Stop the API and frontend: run `stop.bat`. PostgreSQL remains running and data is preserved.
- Restart the app: run `restart.bat`.
- Check PostgreSQL, authenticated database access, API, frontend, and API proxy: run `health-check.bat`.
- Open the application manually at `http://localhost:5800`.

The application binds to loopback interfaces and is intended for use on the local computer.

## Backups

Backups include a PostgreSQL custom-format dump and CSV/XLSX exports. By default, they are stored outside the application folder at `C:\CHRISTO-CAFE-Backups`.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\CHRISTO-CAFE\scripts\Backup-ChristoCafe.ps1 -Reason MANUAL
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\CHRISTO-CAFE\scripts\Verify-ChristoCafeBackup.ps1 -BackupFile 'C:\CHRISTO-CAFE-Backups\<backup-folder>\christo-cafe.dump'
```

Verification restores the dump into a temporary, separate local database and removes that database afterward. Store an additional verified copy on a separate protected drive. Never put a backup containing business data in the application package.

For detailed recovery and offline-transfer procedures, see [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md). For errors, see [TROUBLESHOOTING.md](./TROUBLESHOOTING.md).
