# CHRISTO CAFE — Architecture

A single-computer cafe point-of-sale system. All parts run on Windows on this PC and
talk only over loopback (`127.0.0.1` / `localhost`). There is no Docker, cloud service
or internet dependency at runtime.

```
 Browser  http://localhost:5800
   │  (React web app; every write goes straight to the API)
   ▼
 Web server  127.0.0.1:5800      apps/api/scripts/Serve-ChristoCafeWeb.cjs (Node)
   │  serves apps/web/dist, SPA fallback, security headers
   │  /api/*  → proxied
   ▼
 API  127.0.0.1:3100/api         apps/api/dist/main.js (NestJS 11)
   │  Prisma 6
   ▼
 PostgreSQL 16  127.0.0.1:5432   Windows service postgresql-x64-16 (Automatic)
                                 database christo_cafe
```

## Workspace (pnpm 12, Node 24)

| Package | Purpose |
| --- | --- |
| `packages/contracts` | Shared zod schemas (request validation for API and web), Cairo business-day helpers. |
| `apps/api` | NestJS API, Prisma schema + migrations (`prisma/`), backup runner, the production web server script. |
| `apps/web` | React 19 + Vite 7 (TanStack Query). Dexie is kept only to send a leftover pre-V3 offline queue once. |

## Runtime processes

`Start-ChristoCafe.ps1` (via the Desktop shortcut) starts two hidden processes, each
as `cmd.exe /d /s /c ""node.exe" "<entry>" 1>"<log>" 2>"<log>""`:

| Role | Entry | Port | Logs (`%LOCALAPPDATA%\ChristoCafe\logs`) |
| --- | --- | --- | --- |
| api | `apps\api\dist\main.js` | 3100 | `api.log`, `api.error.log` |
| web | `apps\api\scripts\Serve-ChristoCafeWeb.cjs` | 5800 | `web.log`, `web.error.log` |

The `cmd.exe` wrapper writes the logs, so the launcher never shares its own console
handles with the servers. Process ownership is decided by command line (the node
executable plus this installation's entry file path), never by "any node.exe".
`scripts\lib\ChristoCafe.Runtime.psm1` holds the shared logic used by the Start, Stop,
Restart and Check scripts: configuration, process identification, port-owner lookup,
safe stopping (re-checks process identity and creation time immediately before
stopping), health checks and `runtime.json` state.

Startup sequence: single-instance mutex → configuration validation (database must be
local) → Node ≥ 20 → PostgreSQL service running (start it if needed) → authenticated
database query → build artifacts present → **both ports checked for foreign owners
before anything starts** → for each server: reuse if healthy, otherwise stop stale
CHRISTO CAFE processes of that role and start a new one → wait for health → open
`http://localhost:5800/`.

## Configuration

`.env` at the project root (never committed; see `.env.example`). The API reads it via
`CHRISTO_CAFE_ENV_FILE` (set by the launcher) or `../../.env`, then validates it with
zod. Key values: `DATABASE_URL`, `API_HOST=127.0.0.1`, `API_PORT=3100`,
`WEB_ORIGIN=http://localhost:5800`, `SESSION_TTL_HOURS`, `COOKIE_SECURE=false`
(plain HTTP on loopback), `POSTGRES_SERVICE_NAME`, `CHRISTO_CAFE_BACKUP_DIR`,
`CHECKPOINT_DISABLE=1` (stops the Prisma CLI from contacting the internet).

## API

- Global prefix `/api`; `configureApp()` in `src/app.setup.ts` applies CORS (allowed
  origins: the configured web origin and its `localhost`/`127.0.0.1` twin), cookie
  parser, helmet (HSTS and `upgrade-insecure-requests` off because the app is served over
  loopback HTTP), and a strict global `ValidationPipe`. Request bodies/queries are also
  validated with zod schemas from `packages/contracts`.
- `GET /api/health` (public) runs `SELECT 1`; returns 200 `{status:'ok', database:'ok'}`
  or 503 when the database is unavailable.
- Modules: `auth` (login/logout/me) and `business` — cashier endpoints (catalog, sales,
  sales history, shifts and shift summaries, sync, reports, overview) plus the
  administrator endpoints under `/api/admin/...` (products, categories, users, expenses
  and expense categories, inventory and stock movements, suppliers, purchases, audit)
  and `/api/reports/analytics`. Every admin route carries `@Roles('ADMIN')`; cashiers can
  read only their own sales and shift summaries.
- Business services: `business.service.ts` (sales, shifts, catalog, inventory,
  suppliers), `expenses.service.ts`, `analytics.service.ts`, and `finance.ts` — the one
  place that defines revenue, costed revenue, COGS, gross profit, margin, expenses,
  net result and purchases (see [V2_CHANGELOG.md](./V2_CHANGELOG.md)).
- Returns (V2): the endpoints were removed; a `RETURN` event still queued on a device is
  answered with 409 and nothing is written. Historical return tables are kept.

### Authentication and authorization

- Passwords: bcrypt hashes in `User.passwordHash` (never returned by the API).
- Login creates a random session token; only its SHA-256 hash is stored in `Session`.
  The cookie `cafe_session` is HttpOnly, SameSite=Strict, lifetime `SESSION_TTL_HOURS`.
  Expired sessions are pruned on login.
- Failed logins are rate-limited (8 failures per 15 minutes per username/address → 429);
  the tracking map is bounded. Wrong password, unknown user and inactive user give the
  same 401 message.
- Global `SessionGuard` (everything except `@Public()` routes) also rejects
  state-changing requests whose `Origin` is not an allowed origin. `RolesGuard` enforces
  `ADMIN` vs `CASHIER`. Deactivating a user deletes their sessions; the last active
  administrator cannot be deactivated.

## Web app behaviour

- All API calls are same-origin `/api/...` with cookies.
- **Connectivity** (`src/lib/connectivity.ts`) is measured against the local server
  (`GET /api/health`), not the internet: Wi-Fi on/off is irrelevant. The status is
  re-checked every 30 s (5 s while unreachable) and on focus/online events. TanStack
  Query uses `networkMode: 'always'` so a missing internet connection never pauses
  requests to the local server.
- Sales and shift open/close are sent to `/api/sync` (idempotent by event id; the
  server keeps `SyncReceipt`s) and the screen waits for the answer: the receipt number
  always comes from the server. If the server is down the cashier sees a red banner and
  nothing is sold. A retry of the same sale reuses its event id, so it is never counted
  twice. (V3 removed the IndexedDB outbox, offline sign-in and the service worker; a
  leftover pre-V3 queue is sent once at cashier sign-in, then deleted.)
- Open bills (`HeldOrder`): a cashier keeps an unpaid order under a name and/or table
  (`AppSetting tableCount`, set by the admin), reopens it later and pays it; payment
  marks it `PAID` in the same transaction as the sale.
- Drawer: `GET /shifts/current/summary` returns `cash` (opening cash, cash/InstaPay
  sales, drawer expenses, expected drawer before and after expenses).
- Admin sessions expire after `ADMIN_IDLE_MINUTES` (default 10) without requests
  (`Session.lastSeenAt`); the browser also signs out after 10 minutes without input.
- `GET /system/status` warns when the newest sale/shift is later than the server clock
  (Windows clock moved back).
- **Language:** `src/lib/i18n.ts` uses the English text as the key. Administrators get
  English (`dir="ltr"`); cashiers get Egyptian Arabic (`lang="ar-EG" dir="rtl"`). Known
  server error messages are translated by `tError`; a test checks that every `t('…')`
  string on cashier screens has a translation.
- `public/sw.js` only removes the pre-V3 service worker and its caches.

## Data and backups

- Prisma migrations in `apps/api/prisma/migrations` (applied with
  `prisma migrate deploy`; no reset/dev commands are used in scripts).
- Money is stored in integer minor units; business days run 08:00–08:00 Africa/Cairo.
- Sales are immutable. Historical returns are separate records (read-only since V2).
- Expenses are soft-deleted (`deletedAt`, `deletedBy`, `deleteReason`) and audited;
  deleted expenses are excluded from totals. Supplier purchases are stock, not expenses.
- Backups (`scripts/Backup-ChristoCafe.ps1`): `Database\<run>\christo-cafe.dump`
  (custom-format `pg_dump`) with `manifest.json` (SHA-256 and row counts), and
  `Excel\CHRISTO-CAFE-YYYY-MM.xlsx` for the previous and current business month
  (`apps/api/src/reports/monthly-workbook.ts`, run through `dist/reports/backup-cli.js`;
  also downloadable from Reports). Database copies: all from the last 14 days, then one
  per day up to 6 months, then one per month. Triggered daily by the scheduled task, at
  every shift opening by the API, and manually.
  `Verify-ChristoCafeBackup.ps1` restores into a temporary database and compares row
  counts.

## Tests

| Suite | Command | Scope |
| --- | --- | --- |
| API unit (Jest) | `pnpm --filter @christo-cafe/api test` | auth service, business rules, finance formulas, returns removal |
| API end-to-end (Jest + supertest) | `pnpm test:e2e` | real NestJS app against `christo_cafe_test`, incl. V2 expenses, inventory, purchases, analytics, permissions; V3 tables, open bills, drawer, monthly Excel, idle logout |
| Web unit (Vitest + jsdom) | `pnpm --filter @christo-cafe/web test` | connectivity, sale submission, open bills, pages, CSV export, Arabic coverage, business-day ranges |

## Standalone package

`scripts/New-ChristoCafePackage.ps1` builds a transferable package (bundled Node,
PostgreSQL installer, `app\dist` + `app\dist\public`) installed to `C:\CHRISTO-CAFE`
with configuration in `%ProgramData%\CHRISTO-CAFE\.env` and its own scripts
(`Start-/Stop-ChristoCafe-Standalone.ps1`, `Test-ChristoCafeHealth.ps1`). The root
`start.bat`/`stop.bat`/`restart.bat`/`health-check.bat` detect which layout they are in.
