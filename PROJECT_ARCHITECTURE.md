# CHRISTO CAFE — Architecture

A single-computer cafe point-of-sale system. All parts run on Windows on this PC and
talk only over loopback (`127.0.0.1` / `localhost`). There is no Docker, cloud service
or internet dependency at runtime.

```
 Browser  http://localhost:5800
   │  (React PWA; IndexedDB offline store; service worker app-shell cache)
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
| `apps/web` | React 19 + Vite 7 PWA (TanStack Query, Dexie/IndexedDB, vite-plugin-pwa). |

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
  shifts, returns, sync, reports, overview) plus the administrator endpoints under
  `/api/admin/...` (products, categories, users, inventory, suppliers, purchases,
  returns, audit).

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

## Web app and offline behaviour

- All API calls are same-origin `/api/...` with cookies.
- **Connectivity** (`src/lib/connectivity.ts`) is measured against the local server
  (`GET /api/health`), not the internet: Wi-Fi on/off is irrelevant. The status is
  re-checked every 30 s (5 s while unreachable) and on focus/online events. TanStack
  Query uses `networkMode: 'always'` so a missing internet connection never pauses
  requests to the local server.
- Sales, shift open/close and returns are written to IndexedDB first and sent through
  `/api/sync` (idempotent; the server keeps `SyncReceipt`s). If the server is
  unreachable they stay queued with provisional receipt numbers and sync automatically
  when it is back.
- Offline sign-in: after a successful online sign-in the browser keeps a PBKDF2-derived
  credential verifier for that account, so the same user can sign in while the server
  is down.
- The service worker (Workbox precache) lets the app shell load even with the server
  stopped. IndexedDB and the service worker are per origin: use `http://localhost:5800`.

## Data and backups

- Prisma migrations in `apps/api/prisma/migrations` (applied with
  `prisma migrate deploy`; no reset/dev commands are used in scripts).
- Money is stored in integer minor units; business days run 08:00–08:00 Africa/Cairo.
- Sales and returns are immutable; returns are separate records.
- Backups (`scripts/Backup-ChristoCafe.ps1`): custom-format `pg_dump`, CSV per table,
  Excel workbook, `manifest.json` with SHA-256 and row counts. Triggered daily by the
  scheduled task, at every shift opening by the API, and manually.
  `Verify-ChristoCafeBackup.ps1` restores into a temporary database and compares row
  counts.

## Tests

| Suite | Command | Scope |
| --- | --- | --- |
| API unit (Jest) | `pnpm --filter @christo-cafe/api test` | auth service, business rules |
| API end-to-end (Jest + supertest) | `pnpm test:e2e` | real NestJS app against `christo_cafe_test` |
| Web unit (Vitest + jsdom) | `pnpm --filter @christo-cafe/web test` | connectivity, offline merge, pages |

## Standalone package

`scripts/New-ChristoCafePackage.ps1` builds a transferable package (bundled Node,
PostgreSQL installer, `app\dist` + `app\dist\public`) installed to `C:\CHRISTO-CAFE`
with configuration in `%ProgramData%\CHRISTO-CAFE\.env` and its own scripts
(`Start-/Stop-ChristoCafe-Standalone.ps1`, `Test-ChristoCafeHealth.ps1`). The root
`start.bat`/`stop.bat`/`restart.bat`/`health-check.bat` detect which layout they are in.
