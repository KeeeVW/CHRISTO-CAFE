# CHRISTO CAFE Project Audit

## Application architecture

- PNPM workspace with a NestJS API (`apps/api`), React/Vite PWA (`apps/web`), shared contracts, Prisma, and PostgreSQL.
- The local API listens on loopback port 3100. Vite preview listens on loopback port 5800 and proxies same-origin `/api` requests to the API.
- The current native runtime uses the Windows PostgreSQL service and local Node/Vite processes. Runtime startup requires existing build artifacts and local dependencies; setup/build commands are separate maintenance operations.
- Sales, products, inventory, shifts, returns, reports, and browser print actions are present in the app. Customer names are optional free text attached to sales rather than a separate customer registry. Expenses are explicitly unsupported by the API.

## Current Windows machine state

PostgreSQL 16.15 is installed as the Automatic `postgresql-x64-16` service. Its listener is restricted to `127.0.0.1`, and the project `.env` points the application to local PostgreSQL. Start and stop shortcuts are installed on the current user's Desktop.

Before cutover, a custom-format database backup was written to `backups/pre-native-migration/live-20261128-173119/christo-cafe.dump`, checksum-verified, and restored to native PostgreSQL. Its SHA-256 is `5DF18FA18C2DF31401ED3948745D41A63195089E74607460E4019543AA02BBB0`. The restored data includes 5 users, 180 products, 1 sale, 2 sale lines, 1 shift, 24 categories, 6 inventory items, 1 return, and 3 suppliers. The existing `christo` role and credential were preserved, and the original Docker database volume remains intact.

The former Compose-specific database hostname was `postgres`; the native configuration uses `127.0.0.1:5432`. The active native launcher scripts do not call Docker or Compose. CHRISTO CAFE's prior app/database containers are stopped. Docker Engine remains running for seven other active containers, which were left untouched.

## Verification limits

Actual Desktop start/stop shortcuts, repeated app start/stop, PostgreSQL persistence, health checks, and the existing database counts were verified. The stop script was hardened against exited-process races and PID reuse. A real reboot has not been performed, although the PostgreSQL service is configured for Automatic startup.

The application has not yet been tested with Docker Engine fully off because stopping it would interrupt the seven active containers. It has not been tested with internet disconnected because automatic command review blocked the adapter-disable attempt; no network setting changed. A valid account login and authenticated browser workflows still require manual sign-in. No live sales, returns, inventory changes, or physical prints were submitted during verification.

See [VERIFICATION_REPORT.md](./VERIFICATION_REPORT.md) for exact test results, workflow statuses, and the manual checks still needed.
