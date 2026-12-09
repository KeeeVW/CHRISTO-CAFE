# CHRISTO CAFE Troubleshooting

Run `health-check.bat` (or `Check-ChristoCafe.ps1` in a source installation) first. The check reports PostgreSQL service state, an authenticated database query, API health, frontend assets, the frontend-to-API proxy, and — in a source installation — who owns ports 3100/5800 and how many CHRISTO CAFE servers are running.

## The app says "Server not responding"

This refers to the local CHRISTO CAFE server on this computer, not the internet; Wi-Fi does not matter. Sales can still be made — they are saved in the browser and sync automatically when the server answers again. Run the check, then restart the app with the Desktop shortcut. Do not clear browser data while records are waiting to sync.

## Old address 127.0.0.1:5800

The app is now opened at `http://localhost:5800`. Browsers keep offline data per address, so if records were saved at `http://127.0.0.1:5800` while the server was down, open that address once while the server runs so they sync.

## Startup reports that PostgreSQL is missing or stopped

- Confirm PostgreSQL 16 Server and Command Line Tools were installed from the package.
- In Windows Services, check that `postgresql-x64-16` exists and is running.
- If it is stopped, start it from an elevated PowerShell window:

  ```powershell
  Start-Service postgresql-x64-16
  ```

- Do not delete the PostgreSQL data directory or reinstall over it. If the service is missing or its data directory is uncertain, stop and have the installation reviewed.

## Database connection or authentication fails

- Confirm the target database is local and that the connection settings in `%ProgramData%\CHRISTO-CAFE\.env` use `127.0.0.1`, port `5432`, the expected database, and the correct local role.
- Never share `.env`; it contains credentials.
- Confirm the PostgreSQL service is running and run `health-check.bat` again.
- If a data restore was intended, verify that the restore completed and `-Activate` was used only after verification. Activation keeps the prior `.env` as a timestamped backup.
- Do not reset the database or re-run migrations as a recovery shortcut. Preserve the current database and a backup before making changes.

## API or frontend does not start

- Check `%ProgramData%\CHRISTO-CAFE\logs` for an installed package or `%LOCALAPPDATA%\ChristoCafe\logs` for a source checkout.
- Confirm ports `3100` (API) and `5800` (frontend) are available. The launcher reports the owner of a conflicting port (PID and command line) and does not terminate it or switch ports. Close that program and start again.
- For a source checkout, install Node.js 24.19.0, pnpm 12.14.0, local dependencies, run `scripts\Setup-ChristoCafe.ps1`, and build once (`corepack pnpm build`) before starting. Logs: `%LOCALAPPDATA%\ChristoCafe\logs\launcher.log`, `api*.log`, `web*.log`.
- For an installed package, use its bundled runtime and scripts. Do not move `C:\CHRISTO-CAFE` after creating the desktop shortcut.

## Login is unavailable offline

- The local database and the account must be provisioned before offline use.
- If local offline sign-in is used, that account must have completed the application's required online/local credential setup previously. Check the local account state and offline credential storage before changing authentication settings.
- Do not disable authorization checks or share an administrator password to work around an account problem.
- Confirm Windows date/time and use the exact account credentials. Have an administrator review the account if it is inactive or its password is unknown.

## Backup, verification, or restore fails

- Confirm the PostgreSQL service is running and its PostgreSQL 16 command-line tools exist under `C:\Program Files\PostgreSQL\16\bin`.
- Use the full backup directory. If `manifest.json` is present, do not rename or edit the dump; the scripts validate its size and SHA-256 hash.
- Verify that the PostgreSQL administrator password is correct. The scripts do not print or store it.
- If a restore fails, the prior application database is not dropped. Keep any partially restored `christo_cafe_restore_*` database for inspection and preserve the original dump.
- Do not manually restore over `christo_cafe`, delete a failed restore database, or overwrite `.env` without first backing up the current configuration and data.

## Windows restarts

PostgreSQL starts automatically with Windows. Start the API and frontend with the desktop shortcut or `start.bat`. If the service does not start, inspect Windows Services and PostgreSQL logs before attempting recovery.

## Printing

Install the correct Windows driver and configure the paper width in both Windows printing preferences and the app. A compatible browser and printer are local prerequisites. Test printing with a known saved receipt; do not create a test sale in production data.
