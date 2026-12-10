# CHRISTO CAFE — Project Audit (2026-12-10)

Full audit and recovery of `D:\CHRISTO-CAFE`. Companion documents:
[PROJECT_ARCHITECTURE.md](./PROJECT_ARCHITECTURE.md),
[BUGS_AND_FIXES.md](./BUGS_AND_FIXES.md), [CLEANUP_LOG.md](./CLEANUP_LOG.md),
[LOCAL_SETUP.md](./LOCAL_SETUP.md), [VERIFICATION_REPORT.md](./VERIFICATION_REPORT.md).

## What the project is

A cafe point-of-sale and operations app: cashier sales with receipts, shifts with
reports, separate return records, products/categories/options with ingredient recipes,
inventory with units and stock movements, suppliers and purchases, sales reports with
CSV export and printing, user management and an audit trail. Customer names are optional
text on a sale; expenses are not a feature.

Stack: pnpm 12 monorepo, Node 24, NestJS 11 API, Prisma 6 on PostgreSQL 16, React 19 +
Vite 7 PWA with an IndexedDB offline queue, shared zod contracts.

## State as found (2026-12-09)

- PostgreSQL 16.15 already ran natively as the Automatic Windows service
  `postgresql-x64-16`, listening on `127.0.0.1` only. Data had been migrated from Docker on
  2026-11-28; the old Docker volume was kept. Docker Desktop is installed but nothing in the
  app needs it; the only remaining Docker code was the completed migration script.
- Live data: 5 users, 180 products, 24 categories, 1 sale (2 lines), 1 shift, 1 return,
  6 inventory items, 3 suppliers, 107 audit events. Schema in sync with migrations (no drift).
- Baseline quality: build, lint and existing tests passed (API 33, web 57) — but there
  were no end-to-end tests, and the main user-visible problem was not covered.

### Main problems found

1. The app reported "offline" whenever Windows had no network connection, even though the
   local server worked, and paused its requests in that state (root cause of the
   connectivity complaints).
2. Two divergent ways of running the app, three generations of start/stop scripts, and the
   API serving a stale copy of the frontend.
3. Launcher robustness: PID-file based stopping, half-started system on port conflicts,
   hang when output was piped, duplicate-start races only partly handled.
4. API gaps: health check ignored the database, several endpoints lacked validation,
   sessions never pruned, HSTS sent over plain HTTP, Prisma CLI internet calls.
5. Found during testing: sale-linked returns impossible from the UI; backup verification
   broken under Windows PowerShell 5.1; manual backups ignoring the configured folder.

Details and fixes: [BUGS_AND_FIXES.md](./BUGS_AND_FIXES.md).

## Status after recovery

- One launcher, one stop, one check and one restart script at the project root, a shared
  PowerShell module, and Desktop shortcuts **CHRISTO CAFE** / **Stop CHRISTO CAFE**.
- Fixed ports: web `http://localhost:5800`, API `http://127.0.0.1:3100`. A port held by
  another program is reported, never taken over, and the port is never changed.
- Works with no internet connection: connectivity means "local server reachable"; the built
  frontend makes no external requests (CSP `connect-src 'self'`); offline sales queue and
  sync automatically.
- Tests: API unit 33, API end-to-end 20 (new), web unit 66 — all passing. Lint and
  TypeScript builds clean.
- Live database untouched by testing: all 18 tables' row counts equal the pre-work backup.
- Final verified backup: `D:\CHRISTO-CAFE-Backups\manual-20261210-005324`.

## V2 upgrade (2026-12-10)

Business-management upgrade on the same stack, ports, scripts and database: English
admin / Arabic RTL cashier interface, admin analytics overview, expenses with soft delete
and audit, documented finance formulas, redesigned POS cart, sales and shift history,
reports with CSV export, products search, inventory and suppliers redesign; returns
workflow removed (history kept). Additive migration `20261210_v2_expenses_inventory`,
applied after verified backup `D:\CHRISTO-CAFE-Backups\manual-20261210-015900`.
See [V2_CHANGELOG.md](./V2_CHANGELOG.md), [V2_IMPLEMENTATION_REPORT.md](./V2_IMPLEMENTATION_REPORT.md)
and [V2_TEST_REPORT.md](./V2_TEST_REPORT.md).

## Security notes

- Good: bcrypt passwords, hashed session tokens, HttpOnly SameSite=Strict cookie, origin
  check on state-changing requests, role guard, login rate limit, loopback-only listeners,
  strict CSP on the web server, `.env` git-ignored.
- **`.env` contains the three `BOOTSTRAP_*` passwords in plain text.** They are needed
  only to create accounts in an empty database. Store them somewhere safe, then delete
  those three lines (they were left in place because they may be your only copy).
- **The database role `christo` is a superuser.** Consider a role with only the rights the
  app needs plus `CREATEDB` (used by the e2e tests and backup verification).
- `COOKIE_SECURE=false` is correct for plain HTTP on loopback; do not expose the ports to
  the network without adding HTTPS.

## Not verified (see VERIFICATION_REPORT.md)

(Sign-in with a real account on the live database was confirmed by the owner on 2026-12-10.)

- A real Windows reboot (simulated by a full stop/cold start; PostgreSQL is set to start
  automatically).
- Physically switching off Wi-Fi (simulated: API stopped while the browser stayed open,
  and a headless-browser reload with the network fully disabled).
- The standalone transfer package was not rebuilt or installed on a clean computer.
- Receipt printing on the physical printer (the print call was verified, not the paper).
