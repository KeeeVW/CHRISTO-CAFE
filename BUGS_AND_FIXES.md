# CHRISTO CAFE — Bugs Found and Fixed

Recovery work of 2026-12-09/10. Every fix below was verified by the tests or checks
named in its "Verified by" line. Commit history: `fb36ada` (source as found),
`11637ce` (connectivity/API repair), and the follow-up commit for the rest.

## Connectivity and offline

1. **App said "offline / no connection" while the local server was working.**
   *Cause:* the web app used `navigator.onLine` (false when Wi-Fi is off or the network
   cable is out, even though `localhost` works) and TanStack Query's default
   `networkMode: 'online'` paused every request in that state.
   *Fix:* new `src/lib/connectivity.ts` measures reachability of the local server
   (`/api/health`); all pages, the sync engine, the login banner and the header use it;
   queries/mutations use `networkMode: 'always'`.
   *Verified by:* 6 connectivity unit tests; browser test with the API stopped (banner
   "Server not responding", sale saved on device) and restarted (sale synced
   automatically as receipt #2).

2. **Error messages for an unreachable server were inconsistent** (proxy errors looked
   like server errors). *Fix:* the web server returns 502 with header
   `x-christo-cafe-proxy: api-unreachable`; the API client maps this and network failures
   to one "server unreachable" state. *Verified by:* browser test above.

## API and database

3. **`/api/health` did not check the database.** It now runs `SELECT 1` and answers 503
   when PostgreSQL is unavailable. *Verified by:* e2e test, `Check-ChristoCafe.ps1`.
4. **Missing request validation:** `PATCH` activate/deactivate for products and users
   accepted any body; category creation and the inventory-movements `itemId` query were
   unvalidated (bad values reached the database layer). zod schemas added (`setActiveSchema`,
   `createCategorySchema`, `inventoryMovementsQuerySchema`). *Verified by:* e2e tests
   (400 responses).
5. **Expired sessions were never deleted** and the failed-login tracking map could grow
   without limit. Expired sessions are now pruned at login; the map is pruned and capped.
   *Verified by:* unit tests, e2e lockout/expiry tests.
6. **Helmet sent HSTS and `upgrade-insecure-requests`** for an app served over plain HTTP
   on loopback, which can make browsers rewrite requests to HTTPS. Both disabled; other
   headers kept. *Verified by:* e2e test (no HSTS header), browser tests.
7. **The API also served a stale copy of the web build** (`ServeStaticModule` +
   `apps/api/dist/public`), a second, divergent way to load the UI. Removed; the web
   server is the single frontend server. *Verified by:* build, browser tests.
8. **Prisma CLI contacted the internet** (update checkpoint) during migrations.
   `CHECKPOINT_DISABLE=1` set in `.env`, the launcher, the prisma wrapper, the package
   builder and the standalone installer.
9. **Production build compiled the test files** into `dist`. Added `tsconfig.build.json`.
   API lint now also covers `test/`.

## Web app

10. **Sale-linked returns could not be saved** (found during browser testing). On the
    Returns page every "sold line" option had an empty value, because merging the server's
    sales with this device's cached copies let the cached copy (whose lines have no server
    IDs) overwrite the server's lines. The server record now wins, line IDs are cached on
    the device, and lines without IDs (not yet synced) are not offered.
    *Verified by:* 2 new unit tests; browser test (return saved and synced).
11. **Dashboard greeting** said "Good morning" for any AM hour including midnight; now
    morning/afternoon/evening by Cairo time. *Verified by:* unit test.

## Startup, shutdown and scripts

12. **Two different runtime architectures** (source launcher with `vite preview` + a
    copied build; standalone package with its own web server) and three generations of
    start/stop scripts. Unified on one launcher (`Start-ChristoCafe.ps1`) and the
    production web server script, with shared logic in
    `scripts/lib/ChristoCafe.Runtime.psm1`.
13. **Stop could leave orphans / depended on a PID file.** Processes are now identified by
    command line (node + this installation's entry file), re-verified (creation time) right
    before stopping, children first. Unknown processes are never stopped.
    *Verified by:* bystander node process survived Stop; port held by a foreign program was
    reported and left running.
14. **A port conflict on 5800 left the API half-started.** Both ports are now checked
    before anything starts. *Verified by:* conflict test (0 app processes left, foreign
    program untouched).
15. **Launcher hung when its output was piped** (Windows PowerShell 5.1 `Start-Process`
    redirection makes the server inherit the caller's handles). Servers now start under a
    hidden `cmd.exe` that writes the log files. *Verified by:* piped start returns in ~6 s.
16. **Duplicate starts:** a mutex serialises launchers and healthy servers are reused.
    *Verified by:* two simultaneous starts → one API, one web process, both exit 0.
17. **Backup verification required an interactive password** and did not compare data.
    It now uses the application role when it may create databases and compares every
    table's row count with the manifest.
18. **Backup verification failed under Windows PowerShell 5.1** (found while taking the
    final backup): 5.1 strips the quotes in `SELECT count(*) FROM "Category"` when calling
    `psql`. The SQL is now sent on standard input. *Verified by:* verification passes under
    both PowerShell 5.1 and 7.
19. **Manual backups ignored `CHRISTO_CAFE_BACKUP_DIR`** and went to `C:\CHRISTO-CAFE-Backups`
    while automatic ones went to `D:\CHRISTO-CAFE-Backups`. The script now defaults to the
    configured folder.
20. **Desktop "Stop" shortcut** pointed at the old `scripts\Stop-ChristoCafe.ps1`; shortcuts
    reinstalled to the root scripts and tested.

## Tests added

- 20 API end-to-end tests (`apps/api/test/auth-and-workflow.e2e-spec.ts`) covering
  sign-in, cookies, lockout, origin checks, session expiry, roles, user deactivation,
  last-admin protection and a full business workflow (category → inventory → supplier →
  purchase → product with recipe → shift open → sale → stale-price conflict → stock →
  return → shift report → shift close → audit trail). They run only against a database
  whose name ends in `_test`.
- Web unit tests: connectivity (6), sales merge (2), greeting (1).

## Observations not changed (owner decision needed)

- ~~Products without a recipe have no recorded cost, so reports show their gross profit as
  100 % margin.~~ Resolved in V2: sales without cost data are reported separately and are
  not counted as profit; no cost is invented.
- The database role `christo` is a PostgreSQL superuser. Works, but a least-privilege role
  would be safer (the e2e tests need only `CREATEDB`).

## V2 upgrade (2026-12-10)

Found while building and testing V2; details in [V2_TEST_REPORT.md](./V2_TEST_REPORT.md).

21. **Reports grouped some sales on the wrong day.** "Sales by day" grouped the UTC
    timestamp, so late-evening Cairo sales could land on the next calendar day. It now
    groups by the Cairo business day. *Verified by:* e2e analytics test.
22. **Period filters started a day early between 08:00 and 16:00** (introduced during V2
    development, caught by browser testing): the 08:00 cutoff was applied twice. Fixed in
    `businessToday()`; regression tests added.
23. **POS checkout partly hidden at 1366×768** with a long order. The cart height now fits
    the space below its top edge; checked with 18 lines.
24. **Opening cash rejected Arabic-Indic digits** (٥٠٠). Digits are normalised first.
25. **CSV export wrote count changes as `'+1` text.** Changes are written as plain numbers.

