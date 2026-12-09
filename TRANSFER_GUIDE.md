# CHRISTO CAFE Transfer Guide

## Move the application package

1. Build the Windows standalone package using [INSTALLATION_GUIDE.md](./INSTALLATION_GUIDE.md) and verify its `SHA256SUMS.txt`.
2. Copy the complete `CHRISTO-CAFE-Standalone` folder to trusted removable media. Keep the separately protected business-data backup out of the application package.
3. On the Windows 10/11 x64 target, copy the folder's contents directly to a new `C:\CHRISTO-CAFE` directory. Do not merge it with an existing installation or run it daily from removable media.
4. Run `Install-ChristoCafe.bat` or `start.bat` once as Administrator and follow the PostgreSQL and account setup prompts. Do not continue if existing PostgreSQL data or application state is detected.
5. To migrate existing synchronized records, follow the restore and activation steps in [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md) before normal use. Unsynchronized browser records require separate reconciliation.
6. Confirm `health-check.bat` passes, start the app, and verify accounts and expected business data before accepting the target.

The target package has a bundled Node runtime and PostgreSQL installer. It runs locally without internet. A compatible browser and local printer driver must be available on the target. Printer compatibility is not certified without testing the physical device.

## Daily operation and backups

- Start: `start.bat` or the **CHRISTO CAFE** desktop shortcut.
- Stop the API/frontend: `stop.bat`; PostgreSQL and its data remain running.
- Restart the app: `restart.bat`.
- Check the Windows PostgreSQL service, authenticated DB connection, API, frontend, and proxy: `health-check.bat`.
- Create and verify a backup using the scripts under `C:\CHRISTO-CAFE\scripts`. Keep completed backups outside the app folder and on separate protected storage.

Never copy or share `%ProgramData%\CHRISTO-CAFE\.env`; it contains the local database credentials. For common recovery issues see [TROUBLESHOOTING.md](./TROUBLESHOOTING.md).
