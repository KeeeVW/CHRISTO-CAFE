# Offline Deployment and Data Transfer

## Offline package preparation

Build the standalone package on a connected build computer, then transfer the complete output folder using removable media. The package builder requires:

- Windows x64 and Node.js 24.19.0.
- The repository dependencies already restored from its lockfile with pnpm 12.14.0.
- A local PostgreSQL 16.15 Windows installer named `postgresql-16.15-5-windows-x64.exe`.
- A local Node.js license file.

Supply local file paths to `scripts\New-ChristoCafePackage.ps1`; the builder does not download runtime files. Keep the whole `CHRISTO-CAFE-Standalone` folder together and verify its `SHA256SUMS.txt` after copying. The built package contains the Node runtime, production application dependencies, PostgreSQL installer, migrations, scripts, and documentation. Target setup and normal application operation do not require pnpm, a network connection, or additional package downloads.

The source checkout is not itself a self-contained offline installer. For source-based development, install Node.js 24.19.0, Corepack/pnpm 12.14.0, PostgreSQL 16, and the locked dependencies on the development computer. Restore dependencies from a prepared local pnpm store with:

```powershell
corepack pnpm install --offline --frozen-lockfile
```

## Move existing data to a new Windows computer

### On the source computer

1. Keep the application and source database running while making a backup.
2. Run `Backup-ChristoCafe.ps1 -Reason MANUAL` and wait for the successful completion message.
3. Copy the entire resulting backup directory, including `manifest.json`, the PostgreSQL dump, CSV exports, and Excel workbook, to a separate protected drive.
4. Run `Verify-ChristoCafeBackup.ps1` against `christo-cafe.dump`. A successful verification checks the manifest hash and restores into an isolated database without changing the source database.
5. Keep the backup private. It contains real business records and must not be added to the application package or committed to source control.

### On the target computer

1. Install the standalone package using [INSTALLATION_GUIDE.md](./INSTALLATION_GUIDE.md). The target database must be on the local PostgreSQL service.
2. Copy the verified backup directory to the target computer.
3. First restore without switching the application:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass `
     -File C:\CHRISTO-CAFE\scripts\Restore-ChristoCafeBackup.ps1 `
     -BackupFile 'C:\path\to\backup\christo-cafe.dump'
   ```

   The script creates a new database named `christo_cafe_restore_<timestamp>`, restores into it, checks that public tables exist, and leaves the installed application database and connection setting untouched.

4. After confirming that the selected backup is the intended one and the restore completed successfully, activate that restored database by running the same command with `-Activate`:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass `
     -File C:\CHRISTO-CAFE\scripts\Restore-ChristoCafeBackup.ps1 `
     -BackupFile 'C:\path\to\backup\christo-cafe.dump' `
     -Activate
   ```

   Activation creates and validates a separate restored database first, backs up the existing environment file to a timestamped `.pre-restore-*.bak` file, then changes the application connection to the restored database. The former target database is not dropped or overwritten. If activation fails, the previous connection setting remains in place.

5. Run `health-check.bat`, then `start.bat`. Confirm users, product/catalog records, sales, and other expected data before putting the target into service.
6. Retain the original verified backup and the pre-restore environment-file backup until the transfer has been accepted and another backup has been verified.

The restore process preserves the dump's database schema and records; it does not merge records with data created after the source backup. Do not write live sales on the target before the chosen backup is activated unless you have a separate reconciliation plan.

## Database initialization, persistence, and recovery

- PostgreSQL 16.15 runs as the `postgresql-x64-16` Windows service and is configured to start automatically after Windows restarts.
- Application tables are created by the existing Prisma migrations. The migration files and schema are packaged without modification.
- Application stop/restart operations do not stop PostgreSQL or delete its data.
- Backups are stored outside the application folder. Keep at least one verified backup separate from the target computer.
- `Restore-ChristoCafeBackup.ps1` always restores to a newly named database. Use `-Activate` only after confirming the backup and successful restore; neither mode drops the existing database.
- Recovery databases and `.env.pre-restore-*.bak` files should be retained until data validation is complete.

## Local and external dependencies

The application API, frontend, authentication, and PostgreSQL database run locally. Essential frontend scripts, styles, icons, and fonts are bundled in the production frontend; no CDN is required. The app does not require external authentication or cloud APIs for normal operation.

Windows, the PostgreSQL service, and a compatible browser are target-machine prerequisites. Receipt printing additionally depends on a locally installed Windows printer and driver. Obtain the browser installer and printer-driver package before transferring the computer if those are not already installed. No claim is made that a specific printer model/driver works without testing that hardware.

Offline sign-in requires credentials to exist in the local database or the app's local offline credential store. Administrator and cashier accounts use the application's existing authentication and authorization rules; a newly installed account must be provisioned before the target is disconnected. This deployment guide does not bypass authentication or account permissions.
