# CHRISTO CAFE Development Setup

## Requirements

- Windows 10/11 x64.
- Node.js 24.19.0 with Corepack and pnpm 12.14.0.
- Local PostgreSQL 16 with a Windows service (default: `postgresql-x64-16`) listening on `127.0.0.1:5432`.
- The workspace dependencies, restored before going offline.

## First setup

1. Copy `.env.example` to `.env`, then set a private password and a local PostgreSQL `DATABASE_URL`. Set `POSTGRES_SERVICE_NAME` if the Windows service has a non-default name. Do not copy production credentials or commit `.env`.
2. Install dependencies and generate Prisma Client:

   ```powershell
   corepack pnpm install --frozen-lockfile
   corepack pnpm db:generate
   ```

3. Apply the existing migrations to the intended local database:

   ```powershell
   corepack pnpm db:migrate
   ```

   Back up and verify data before schema updates. The migration command deploys existing migrations; it does not reset the database.

4. If this is a new development database, set the three bootstrap password variables in `.env`, then run `corepack pnpm db:bootstrap` once.
5. Run `corepack pnpm dev`. The web UI is at `http://localhost:5800`; API requests use the same-origin `/api` path.

For disconnected development, prepare the pnpm store on a connected build computer and restore from that cache with:

```powershell
corepack pnpm install --offline --frozen-lockfile
```

`scripts\Setup-ChristoCafe.ps1 -Offline` performs the version, local database, dependency, and Prisma checks without intentionally contacting a package registry.

## Production run and process management

After `corepack pnpm build`, run `Start-ChristoCafe.ps1` (`start.bat`, or the Desktop shortcut). It checks PostgreSQL and database authentication and that the build exists, starts the API (`127.0.0.1:3100`) and web server (`localhost:5800`), verifies health, and opens the app. It reuses healthy servers, never starts duplicates, and never stops or works around a program that holds port 3100 or 5800 — it reports it.

- `Stop-ChristoCafe.ps1` (`stop.bat`): stops only CHRISTO CAFE's own server processes, identified by their command line; PostgreSQL remains running.
- `Restart-ChristoCafe.ps1` (`restart.bat`): stop then start.
- `Check-ChristoCafe.ps1` (`health-check.bat`): read-only PASS/FAIL report of the PostgreSQL service, an authenticated query, API, web page and assets, the `/api` proxy, the sign-in endpoint, port owners and process counts.
- `corepack pnpm test:e2e`: API end-to-end tests against the separate `christo_cafe_test` database.

Stop the running app before `corepack pnpm dev`, which uses the same ports.

Source launcher logs are under `%LOCALAPPDATA%\ChristoCafe\logs`. Do not change `.env` while the application is running. For a fresh native database installation or data transfer, see [INSTALLATION_GUIDE.md](./INSTALLATION_GUIDE.md) and [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md).

## Browser cache recovery

The PWA worker is disabled in development to avoid caching development HTML at the production preview origin. A cleanup worker removes obsolete development worker registrations and Workbox caches. If a browser still displays a stale page, reload after the updated build is served. If necessary, unregister the old worker for `http://localhost:5800`; do not clear IndexedDB while unsynchronized business records remain.

## Data safety

- Do not run `prisma migrate reset` against a database containing business data.
- The database backup scripts do not include browser IndexedDB queues that have not synchronized to PostgreSQL.
- Keep backups separate from the application source/package and verify a dump before recovery.
- The standalone target uses a local PostgreSQL service and data directory; it is separate from this development database unless an operator deliberately restores and activates a backup.

## Known validation limits

A source checkout requires installed local software and dependencies; it is not the transferable offline package. Full offline behavior, a clean-computer installation, a Windows reboot, and printer hardware must be verified on their actual target systems before relying on them.
