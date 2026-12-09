# CHRISTO CAFE Standalone Windows Deployment

## Architecture

The standalone package runs the production NestJS API and React frontend on the local computer. The API listens at `127.0.0.1:3100`; the frontend listens at `127.0.0.1:5800` and proxies `/api` to the API. PostgreSQL 16.15 is installed as the Windows service `postgresql-x64-16`; its database directory remains outside the application folder.

The package bundles Node.js 24.19.0, production dependencies, application assets, Prisma migrations, and the PostgreSQL Windows installer. Installation and normal use are local and do not require internet access. This is a Windows service installation, not an extracted database server; the first install requires Administrator approval. Google Chrome or another compatible local browser and local printer drivers are target-machine prerequisites.

## Install and operate

Follow [INSTALLATION_GUIDE.md](./INSTALLATION_GUIDE.md) for target prerequisites, first install, startup, stop, restart, and health check. The installer refuses to overwrite an existing PostgreSQL setup, existing application state, or an occupied required port.

- Start or complete first-time installation: `start.bat`.
- Stop only the application API/frontend: `stop.bat`. PostgreSQL remains running.
- Restart the app processes: `restart.bat`.
- Check database, API, frontend, and proxy: `health-check.bat`.
- Logs: `%ProgramData%\CHRISTO-CAFE\logs`.

The PostgreSQL service is configured to start with Windows. The app starts on demand from the desktop shortcut or BAT file after a user signs in.

## Data transfer and backup

The app package excludes environment secrets, live database content, exports, and browser queues. To migrate synchronized data, create and verify a separate backup on the source computer and transfer it securely.

`Restore-ChristoCafeBackup.ps1` restores to a unique new database. By default, it leaves application configuration unchanged. After a successful restore and operator review, pass `-Activate` to update the application environment to use that new database; the existing database remains intact and the previous environment file is backed up. Detailed commands and checks are in [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md).

Backups are not encrypted by the scripts. Restrict access to them and retain a second verified copy separately. Unsynchronized records in browser IndexedDB are not included in PostgreSQL backups and must be reconciled separately.

## Validation status

Package-build and source-code checks do not prove operation on a clean target computer. Installation, Windows restart behavior, account access, restored data, browser behavior, and printing should be verified on the intended offline computer before production use.
