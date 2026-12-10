# CHRISTO CAFE — Verification Report

**Updated:** 2026-12-10, on the existing Windows 11 PC (Node 24.19.0, PostgreSQL 16.15
service `postgresql-x64-16`, Automatic start). Docker Desktop was **not running** during
any of these tests (no Docker processes; `com.docker.service` stopped).

Only results that were actually executed are listed. Real accounts were never used for
testing: browser tests ran against a restored copy of the database with generated test
accounts, and automated tests run against `christo_cafe_test`.

## V2 upgrade (2026-12-10)

V2 results are in [V2_TEST_REPORT.md](./V2_TEST_REPORT.md): API unit 33/33, API e2e
28/28, web unit 85/85, lint and type checks clean, plus a browser walkthrough of every
new page on an isolated restored copy. The tables below are the earlier recovery
verification and are kept for the record.

## Automated tests (recovery, before V2)

| Check | Result |
| --- | --- |
| Workspace build (`pnpm -r build`: contracts, API, web) | Passed (web bundle-size warning only) |
| Lint / type check (API incl. tests, web) | Passed |
| API unit tests (Jest) | 33 / 33 passed |
| API end-to-end tests (real app + PostgreSQL `christo_cafe_test`) | 20 / 20 passed |
| Web unit tests (Vitest) | 66 / 66 passed (12 files) |
| Prisma migrations on a fresh database; `migrate diff` live DB vs. schema | Applied cleanly; no drift |

End-to-end coverage: health; login success and cookie flags; case/space-insensitive
username; `127.0.0.1` origin accepted, foreign origin rejected; wrong password / unknown /
inactive user → identical 401; validation 400s; lockout 429; session restore; logout;
expired session; cashier blocked from admin endpoints; user list without password hashes;
deactivation ends sessions; last-admin protection; complete business workflow (see
[BUGS_AND_FIXES.md](./BUGS_AND_FIXES.md)).

## Startup / shutdown (real scripts on this PC)

| Scenario | Result |
| --- | --- |
| Cold start (nothing running) | Started, all `Check-ChristoCafe.ps1` checks PASS |
| Start while running | Both servers reused, no duplicates |
| Two starts at the same moment | One API + one web process; both launchers exit 0 |
| API process killed, then start | Only the API restarted; web reused |
| Stop with an unrelated Node.js process running | Only CHRISTO CAFE processes stopped; the other process kept running |
| Port 5800 held by another program | Start refused with the program's PID and command line; that program left running; nothing half-started |
| Launcher output piped by another program | Returns in about 6 s (previously hung) |
| Desktop shortcut **CHRISTO CAFE** | Works (launcher log confirms reuse of healthy servers) |
| `Restart-ChristoCafe.ps1` after rebuild | Stop + start OK; all checks PASS |

## Browser tests (built-in browser, copy of the data, test accounts)

All 10 pages opened without errors for the administrator. Cashier saw only the 5 cashier
pages; `/users` showed "This area is restricted" and the API answered 403. Wrong password
rejected; sign-out cleared the session (401 afterwards).

Cashier workflow: opened a shift (automatic pre-shift backup ran), sold two items (cash,
EGP 140; receipt shown and synced; print call made), reloaded the page (sale still there),
recorded a sale-linked return (EGP 70) — **this exposed the returns bug that was then
fixed and retested** — and closed the shift. Administrator: report showed 2 orders,
EGP 165 revenue, EGP 70 returns, correct per-product lines; CSV export produced the right
file; shift history listed the closed shift.

Console: only expected messages (401 before sign-in, the deliberate 403, 502 while the API
was intentionally stopped). No Content-Security-Policy violations.

## Offline / no-internet behaviour

| Check | Result |
| --- | --- |
| External requests from the running app | None — every request went to the local origin |
| External URLs in the built frontend | Only library error-message links and XML namespaces (never fetched); CSP `connect-src 'self'` would block any |
| API stopped while the app was open | Header "Server not responding"; page reload kept the session; sale saved on the device with a provisional receipt |
| API started again | Queued sale synced automatically (receipt #2), "0 waiting to sync" |
| Service worker (headless Microsoft Edge) | Registered and activated; 8 files cached; **full reload with the network disabled still loaded the app**; no CSP violations or console errors |
| Connectivity no longer tied to Windows network status | Unit tests for the reachability monitor; the app only checks `http://localhost:5800/api/health` |

The Claude built-in browser pane cannot run service workers at all (it failed the same way
on a plain test server), so the service-worker check was done in headless Edge instead.

## Data safety

- Before work: backup `D:\CHRISTO-CAFE-Backups\manual-20261210-000232`, restore-verified.
- After work: backup `D:\CHRISTO-CAFE-Backups\manual-20261210-005324`
  (dump SHA-256 `E3AD243C90254D2CDAFE8925D64C87D2FF6FC0414326AF5990C1AD24C5101297`),
  restore-verified under both Windows PowerShell 5.1 and PowerShell 7 (18 tables' row
  counts match).
- Live database row counts after all testing are identical to the pre-work backup in all
  18 tables. No users, passwords or business records were changed.

## Real account

- 2026-12-10: the owner signed in with a real account at http://localhost:5800 on the
  live database — confirmed working.

## Not verified

- A real Windows reboot. PostgreSQL is set to Automatic; the app starts with the Desktop
  shortcut, and a full stop → cold start was tested.
- Turning Wi-Fi off physically (the tests above simulate it more strictly: server down,
  and network fully disabled in the browser).
- Printing on the physical receipt printer (the app's print call was verified).
- Building the standalone transfer package and installing it on a clean computer.
