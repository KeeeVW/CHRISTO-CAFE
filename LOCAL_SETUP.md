# CHRISTO CAFE — Local Setup and Daily Use

Everything runs on this one Windows computer. No Docker, no cloud service and no
internet connection are needed — only the local PostgreSQL service and Node.js.

| What | Address |
| --- | --- |
| The app (open this in the browser) | http://localhost:5800 |
| API (used by the app, not opened directly) | http://127.0.0.1:3100/api |
| Database | PostgreSQL 16 service `postgresql-x64-16`, `127.0.0.1:5432`, database `christo_cafe` |

## Daily use

- **Start:** double-click **CHRISTO CAFE** on the Desktop. It checks the database,
  starts the servers if they are not already running, and opens the app.
  Clicking it again while the app runs just opens the app again — it never starts duplicates.
- **Stop:** double-click **Stop CHRISTO CAFE**. Only CHRISTO CAFE's own servers are
  stopped; PostgreSQL and all data stay as they are.
- After a Windows restart, PostgreSQL starts by itself; click **CHRISTO CAFE** to start the app.

The same actions from PowerShell in `D:\CHRISTO-CAFE`:

```powershell
.\Start-ChristoCafe.ps1
```

```powershell
.\Stop-ChristoCafe.ps1
```

```powershell
.\Restart-ChristoCafe.ps1
```

```powershell
.\Check-ChristoCafe.ps1
```

(`start.bat`, `stop.bat`, `restart.bat` and `health-check.bat` do the same.)
`Start-ChristoCafe.ps1 -NoBrowser` starts without opening the browser; `-NoUi` reports
errors in the console instead of a message box.

`Check-ChristoCafe.ps1` is read-only. It prints PASS/FAIL for: configuration, the
PostgreSQL service (and that it starts automatically), a real database query, API
health, the web page and its files, the sign-in endpoint, who owns ports 3100/5800,
and that exactly one API and one web server are running.

### Who sees what (V2)

- **Administrator** (English): Overview, Point of sale, Sales history, Shift history,
  Expenses, Sales reports, Products, Inventory, Suppliers & purchases, User management.
- **Cashier** — Morning and Night accounts (Egyptian Arabic, right-to-left): Home,
  Point of sale, Sales history and Shift history, limited to their own sales and shifts.
- Business days run 08:00 → 08:00 Cairo time in every period filter and report.
- After updating the app, if the browser still shows the old screens, reload once
  (the app caches its files for offline use).
  See [V2_CHANGELOG.md](./V2_CHANGELOG.md).

## If something goes wrong

- A message box or console message explains the problem. Logs are in
  `%LOCALAPPDATA%\ChristoCafe\logs` (`launcher.log`, `api.log`, `api.error.log`,
  `web.log`, `web.error.log`; the previous run is kept as `*.previous`).
- **"Port 5800 (or 3100) is used by another program"** — the message names the
  program. CHRISTO CAFE never stops programs it did not start and never moves to
  another port. Close that program, then start CHRISTO CAFE again.
- **PostgreSQL stopped** — the launcher tries to start it. If Windows refuses
  (needs administrator rights), start the `postgresql-x64-16` service from
  `services.msc`.
- **"The application is not built"** — run the build commands below once.
- Header shows **"Server not responding"** — the app keeps working on this device
  (sales are saved locally and sync automatically when the server is back). Run
  `Check-ChristoCafe.ps1` or restart the app.

See [TROUBLESHOOTING.md](./TROUBLESHOOTING.md) for more.

## First-time setup / rebuilding from source

Requirements: Windows 10/11 x64, Node.js 24 (with Corepack; pnpm 12.14.0 is pinned
in `package.json`), PostgreSQL 16 as a Windows service, and the dependency store
already downloaded (all commands below work offline).

1. Configuration: copy `.env.example` to `.env` and set the real database password
   in `DATABASE_URL`. `.env` holds secrets and is ignored by git.
2. Install, generate the database client and build:

   ```powershell
   corepack pnpm install --offline --frozen-lockfile
   ```

   ```powershell
   corepack pnpm db:generate
   ```

   ```powershell
   corepack pnpm build
   ```

3. Apply database migrations (only adds new migrations; never resets data —
   take a backup first):

   ```powershell
   corepack pnpm db:migrate
   ```

4. Only for a brand-new **empty** database: set the three `BOOTSTRAP_*` passwords in
   `.env`, run `corepack pnpm db:bootstrap` once, then remove them from `.env`.
5. Desktop shortcuts:

   ```powershell
   .\scripts\Install-ChristoCafeShortcuts.ps1
   ```

After changing source code: `corepack pnpm build`, then `.\Restart-ChristoCafe.ps1`.

## Development and tests

```powershell
corepack pnpm dev
```

```powershell
corepack pnpm lint
```

```powershell
corepack pnpm test
```

```powershell
corepack pnpm test:e2e
```

`pnpm dev` runs the API in watch mode and the Vite dev server on port 5800, so stop
the running app first. `pnpm test:e2e` runs the API end-to-end tests against a
separate database, `christo_cafe_test` (created/migrated automatically; the tests
refuse to run against any database whose name does not end in `_test`). They never
touch `christo_cafe`.

## Backups

- Automatic: scheduled task **CHRISTO CAFE Daily Backup**, and a backup whenever a
  cashier opens a shift. Location: `D:\CHRISTO-CAFE-Backups` (`CHRISTO_CAFE_BACKUP_DIR`).
  Each backup is a PostgreSQL dump + CSV files + an Excel workbook + `manifest.json`
  with a SHA-256 checksum and row counts.
- Manual backup and verification:

  ```powershell
  .\scripts\Backup-ChristoCafe.ps1 -Reason MANUAL
  ```

  ```powershell
  .\scripts\Verify-ChristoCafeBackup.ps1 -BackupFile D:\CHRISTO-CAFE-Backups\<folder>\christo-cafe.dump
  ```

  Without `-OutputDirectory` the backup goes to `CHRISTO_CAFE_BACKUP_DIR` from `.env`.

  Verification restores the dump into a temporary database, compares every table's
  row count with the manifest, then drops only that temporary database.
- Restores: see [OFFLINE_DEPLOYMENT_GUIDE.md](./OFFLINE_DEPLOYMENT_GUIDE.md). A restore
  goes into a new database and is activated only after verification.
- Sales saved on a device while the server was unreachable live in that browser
  until they sync; they are not in PostgreSQL backups until then.

## Browser address

Use **http://localhost:5800**. The earlier launcher opened `http://127.0.0.1:5800`.
Browsers keep offline data separately per address, so if that old address was used
while the server was down, open http://127.0.0.1:5800 once while the server is
running so anything waiting there syncs, then keep using localhost.
