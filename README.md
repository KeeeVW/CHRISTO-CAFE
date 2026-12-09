# CHRISTO CAFE

CHRISTO CAFE is a local point-of-sale and cafe operations app with cashier sales, returns, shifts, product and recipe setup, inventory, suppliers, purchases, and reporting. Its React PWA supports locally queued cashier activity and later synchronization. The NestJS API uses PostgreSQL through Prisma.

## Windows deployment

The recommended target is the standalone Windows 10/11 x64 package. It includes the production application, Node.js 24.19.0, and a PostgreSQL 16.15 installer. Package creation uses local files and does not download the runtime installer or license.

- [Installation guide](./INSTALLATION_GUIDE.md)
- [Offline deployment and data transfer](./OFFLINE_DEPLOYMENT_GUIDE.md)
- [Troubleshooting](./TROUBLESHOOTING.md)

The standalone installer needs Windows Administrator approval on first installation. Daily operation uses `start.bat`, `stop.bat`, `restart.bat`, and `health-check.bat`. PostgreSQL runs as a local Windows service and keeps its data outside the application folder. The app binds to the local computer at `localhost:5800`; the API listens on `127.0.0.1:3100`.

## Source development

The source workspace uses Node.js 24.19.0, Corepack/pnpm 12.14.0, and a local PostgreSQL 16 service. Configure `.env` from `.env.example` with a local PostgreSQL URL and private credentials. Keep `.env` out of source control.

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm db:generate
corepack pnpm db:migrate
corepack pnpm dev
```

For source-tree production preview, build the workspace and run `start.bat`; the launcher checks the local database, builds missing artifacts, starts the API/frontend, and verifies health. `scripts\Setup-ChristoCafe.ps1 -Offline` uses only the local pnpm store.

## Data safety and offline sign-in

Backups include a custom-format PostgreSQL dump and CSV/XLSX exports. Create and verify them with the scripts in `scripts\`; store a second copy separately. The offline deployment guide explains restoring to a new database and, only after verification, activating it without overwriting the former database.

Offline sign-in requires the account (including an administrator account) to have completed the application's supported credential setup on that device. Unsynchronized records are held in browser IndexedDB and are not included in PostgreSQL backups; synchronize or otherwise reconcile them before moving devices or clearing browser data.

The database schema and migration history remain in `apps\api\prisma`. See [development setup](./DEVELOPMENT_SETUP.md) for source development and [production deployment](./PRODUCTION_DEPLOYMENT.md) for installed operations.
