# CHRISTO CAFE Local Runtime Verification

**Updated:** 2026-11-28 on the existing Windows PC.

## Current result

The native PostgreSQL service, API, and frontend are running locally. The current health check reports a healthy PostgreSQL service, successful authenticated query to the application database, healthy API, frontend, and frontend-to-API proxy. PostgreSQL listens on loopback (`127.0.0.1`), and the application uses the local PostgreSQL URL.

This does **not** yet prove a successful real-user login, authenticated business workflows, a full Docker-Engine-off run, or a run with internet disconnected. The login and network checks need manual participation as described below.

## Data and database safety

- The verified pre-cutover backup remains at `backups/pre-native-migration/live-20261128-173119/christo-cafe.dump`. SHA-256: `5DF18FA18C2DF31401ED3948745D41A63195089E74607460E4019543AA02BBB0`.
- PostgreSQL 16.15 runs as the Windows service `postgresql-x64-16`, configured for Automatic startup. A real Windows reboot was not performed, so post-reboot startup has not been observed.
- The restored database is `christo_cafe`; the existing `christo` role and credential were preserved. No users or passwords were changed.
- Read-only counts after the start/stop checks remained: 5 users, 180 products, 1 sale, 2 sale lines, 1 shift, 24 categories, 6 inventory items, 1 return, and 3 suppliers. The original Docker database volume was retained. No business records were created or changed during these checks.

## Docker Engine independence

- The previous runtime's Docker-specific dependency was the Compose database hostname `postgres`. The native `.env` points to PostgreSQL at `127.0.0.1:5432`.
- The current start, stop, and health scripts use the local PostgreSQL Windows service and local Node/Vite processes. The start path checks already-built files and starts the API/frontend directly; it does not call Docker, Compose, or Corepack. The runtime code uses same-origin `/api` requests. Docker references found in the current source are historical migration/report text, not runtime calls.
- The CHRISTO CAFE native app passed startup and health checks while the prior app/database containers were stopped. This proves the native run does not need those containers. The Docker Engine itself remained **ON**, so a whole-engine-off success is not claimed.
- I left seven active Docker containers untouched because stopping the Engine would terminate them: three `ghcr.io/microsoft/mcp-dotnet-samples/awesome-copilot:latest` containers; `ch-cafe-test-26632c74-app-1` and `ch-cafe-test-26632c74-postgres-1` (ports 13100, 15800, 16000); and `dockerproj-backend-1` and `dockerproj-db-1` (ports 3000 and 3307). They are outside the native launcher state. The safe alternative actually tested was to stop only CHRISTO CAFE's prior app/database containers and run the native app with the Engine still available. Full Docker Engine independence remains unverified.

## Authentication and offline operation

- A local invalid sign-in returned HTTP 401 through the frontend proxy. This verifies that the API reached the database and rejected invalid credentials; it is **not** a successful user login.
- The shared browser is still at `http://127.0.0.1:5800/login`. No password was requested, captured, or reported. Dashboard loading and authenticated API requests remain unverified until an existing account signs in manually.
- Browser resource inspection of the login page observed requests from the loopback origin only. Source inspection found same-origin API calls and no app-runtime CDN, remote-font, analytics, or external-auth reference. This is a static/source and login-page check, not an offline runtime test.
- I attempted a controlled test that would temporarily disable the active Wi-Fi adapter and automatically restore it. Automatic command review blocked the elevated adapter-disable command at process creation; no adapter or network setting was changed. Therefore, the application has **not** been tested with internet disconnected.
- To finish these checks, sign in directly in the shared browser using an existing account, without sending the password here. With the app page open, manually turn Wi-Fi off in Windows Quick Settings for about 30 seconds and reply while it is off; localhost can remain available. The local health check and browser can then be checked during that interval.

## Business workflows

These statuses distinguish automated checks and source inspection from real authenticated browser use. **No login-gated business workflow was exercised in the browser, and no live business mutation was submitted.**

| Workflow | Result | Evidence / limitation |
|---|---|---|
| Login, dashboard, authenticated API | Not verified | The invalid-login 401 is not a successful login. Awaiting manual sign-in. |
| Sales and sale history | Not verified in browser | One existing sale and two sale lines were counted read-only; this is not a sale workflow test. |
| Products and inventory | Not verified in browser | Product/inventory screens and changes were not exercised. Existing counts were read-only. |
| Customers | No separate customer registry is implemented | The POS has an optional free-text “Customer / Table Name” field; it is sale metadata, not a customer-management workflow. It was not exercised. |
| Shifts and cash handling | Not verified in browser | One existing shift was counted read-only; opening, cash recording, and closing were not exercised. |
| Expenses | Unsupported | The API reports `expenses: supported: false`; expense records are not modeled separately from returns. |
| Returns | Implemented, not verified in browser | Return UI/API code and one existing record are present; no return was submitted or reviewed through an authenticated session. |
| Reports | Implemented, not verified in browser | Report UI/API was not opened after authentication. |
| Printing | Browser print actions are implemented; physical printing unverified | Receipt, shift-report, and report screens call `window.print()`. No print dialog or physical printer/cash drawer was tested. |

## Startup and shutdown

- Invoked the actual Desktop shortcut `CHRISTO CAFE.lnk`; it started the local API and frontend and opened the application. Repeating start did not create duplicate listeners on ports 3100 and 5800.
- Invoked the actual Desktop shortcut `Stop CHRISTO CAFE.lnk`; it stopped launcher-owned app processes, cleared the app listeners, and left PostgreSQL running. Repeated stop completed as a no-op. Subsequent start and health checks passed.
- Hardened [`scripts/Stop-ChristoCafe.ps1`](./scripts/Stop-ChristoCafe.ps1) to skip processes that have already exited and to verify process creation time before stopping a recorded PID. The earlier reported stop failure was traced to a stale `$LASTEXITCODE` in the check harness; the app stop itself had completed. The Desktop stop shortcut was retested after hardening.
- The app startup path no longer invokes Corepack to auto-build or fetch dependencies. It requires existing production build artifacts and uses the local Node and Vite files.
- PostgreSQL's Automatic service setting was verified, but Windows reboot behavior remains untested. Database persistence was checked by comparing the read-only row counts after repeated app start/stop cycles; counts remained unchanged.

## Test layers and prior verification

- **Automated tests (previously run):** API 33 passed; frontend 57 passed. Workspace lint, production API/frontend builds, TypeScript contract check, and Prisma schema validation passed. These do not establish end-to-end authenticated workflow success.
- **Local service/API checks (current):** PostgreSQL service, authenticated database query, API health, frontend health, and frontend API proxy all passed. Invalid login returned 401.
- **Browser checks (current):** Login page loaded and its observed resources were loopback-only. No successful login or business workflow was tested.
- **Physical-device checks:** No internet-disconnect interval, Windows reboot, receipt printer, or cash drawer test was completed.
