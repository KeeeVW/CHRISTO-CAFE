# CHRISTO CAFE — Cleanup Log

Nothing below touched the database contents, PostgreSQL data, user accounts or existing
backups. Every removed source file is recoverable from git commit `fb36ada`
("Checkpoint: CHRISTO CAFE source as found before recovery work"). Untracked files were
moved to the Windows Recycle Bin rather than permanently deleted.

## Safety steps taken first

- Git checkpoint commit `fb36ada` of the source as found.
- Verified database backup `D:\CHRISTO-CAFE-Backups\manual-20261210-000232`
  (dump SHA-256 `4FD87B86…B4BB13D`, restore-tested, 18 tables' row counts matched).
- Copy of the configuration: `backups\.env.pre-refactor-20261210` (contains secrets; git-ignored).

## Removed from source control (git rm)

| File | Reason |
| --- | --- |
| `scripts/Start-ChristoCafe.ps1` | Old launcher (vite preview + copied build); replaced by root `Start-ChristoCafe.ps1`. |
| `scripts/Start-ChristoCafe-Service.ps1` | Old per-service runner used by that launcher. |
| `scripts/Stop-ChristoCafe.ps1` | Old PID-file based stop; replaced by root `Stop-ChristoCafe.ps1`. |
| `scripts/Migrate-ChristoCafeToNativePostgres.ps1` | One-time Docker → native PostgreSQL migration, already completed (2026-11-28); the only remaining Docker runtime code. |
| `scripts/Copy-ChristoCafeWebBuild.cjs` | Copied the web build into the API for `ServeStaticModule`, which was removed. |
| `Backup-ChristoCafe.ps1`, `Verify-ChristoCafeBackup.ps1` (root) | Duplicate wrappers of the scripts in `scripts\`. |
| `apps/api/.env.example` | Duplicate, outdated; the single `.env.example` is at the root. |

## Removed dependencies

- `@nestjs/serve-static` (API) — no longer used. Removed offline (`pnpm remove --offline`).

## Untracked files moved to the Recycle Bin

| Item | Reason |
| --- | --- |
| `powershell.exe` (project root) | Byte-identical copy of the Windows system binary (same SHA-256); not part of the app. Also added to `.gitignore`. |
| `.playwright-mcp\` | Console logs left by an earlier browser-automation tool (Oct–Nov 2026). |
| `apps\web\tsconfig.tsbuildinfo` | TypeScript incremental build cache; regenerated as needed (`*.tsbuildinfo` ignored). |

## Temporary items created and removed during this work

- Database `christo_cafe_ui_test` (a restore of the verified backup plus two generated test
  accounts, used for browser testing) — dropped afterwards.
- Test backups written by that UI-test stack went to the session scratch folder, not to
  `D:\CHRISTO-CAFE-Backups`.

## Kept on purpose

- `christo_cafe_test` database — used by `pnpm test:e2e`; contains only test data.
- All backups: `backups\pre-native-migration\*`, `D:\CHRISTO-CAFE-Backups\*`,
  `C:\CHRISTO-CAFE-Backups\shift-open-*` (older shift backups from before the backup folder
  moved to `D:`).
- The old Docker database volume from before the native migration (not touched; Docker is
  not needed by the app). Delete it only when you are sure it is no longer wanted.
- Standalone-package scripts (`scripts\*-Standalone.ps1`, `Test-ChristoCafeHealth.ps1`,
  `Install-ChristoCafe*.ps1/.bat`, `START-/STOP-CHRISTO-CAFE.bat`,
  `Start-/Stop-ChristoCafe.bat`, `Create-ChristoCafeDesktopShortcut.ps1`) — used by
  `New-ChristoCafePackage.ps1` for the transferable package.
- `apps/web` `preview` script (`vite preview` on 5800) — a developer convenience, not used
  by the launcher.
- Package documents (`INSTALLATION_GUIDE.md`, `OFFLINE_DEPLOYMENT_GUIDE.md`,
  `PRODUCTION_DEPLOYMENT.md`, `TRANSFER_GUIDE.md`) — copied into the package by name.

## .gitignore additions

`/powershell.exe`, `.playwright-mcp/`, `apps/.prisma-validation-client/`, `*.tsbuildinfo`.

## .env changes

Appended (existing values untouched): `POSTGRES_SERVICE_NAME=postgresql-x64-16`,
`CHRISTO_CAFE_BACKUP_DIR=D:\CHRISTO-CAFE-Backups`, `CHECKPOINT_DISABLE=1`.
