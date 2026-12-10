# CHRISTO CAFE V2 — Test Report

Date: 2026-12-10. All results below are from actual runs in this session. Nothing was
tested against live accounts or with destructive actions on the live database.

## Automated tests

| Suite | Command | Result |
| --- | --- | --- |
| API lint | `pnpm --filter @christo-cafe/api lint` | clean |
| API typecheck | `tsc --noEmit` (apps/api) | clean |
| API unit (Jest) | `pnpm --filter @christo-cafe/api test` | **33 / 33 passed** (5 suites) |
| API end-to-end (Jest + supertest, real NestJS + PostgreSQL `christo_cafe_test`) | `pnpm test:e2e` | **28 / 28 passed** (2 suites) |
| Web typecheck | `tsc --noEmit` (apps/web) | clean |
| Web lint | `eslint src` | clean |
| Web unit (Vitest + jsdom) | `pnpm --filter @christo-cafe/web test` | **85 / 85 passed** (14 files) |
| Builds | `nest build`, `vite build` | succeed (Vite reports a >500 kB chunk warning only) |

New V2 tests:

- `finance.spec.ts`: gross profit only on costed revenue; net result; empty period;
  percentage change without division by zero; Morning/Night classification.
- `business.returns-removed.spec.ts`: a queued `RETURN` sync event gets a conflict and
  writes nothing; return listing methods are gone.
- `v2-business.e2e-spec.ts`: cashiers are refused every V2 admin feature (403);
  expense categories; stock items and stock in/out/adjust; a morning-shift sale with
  costed and uncosted products; expenses with soft delete; a supplier purchase that
  updates stock and is not counted as an expense; shift summary and analytics agree;
  supplier search by supplied material.
- Web: `reports-page.test.ts` (CSV title, range, export time, filters, formulas,
  numeric changes, quoting and formula neutralising), `i18n-coverage.test.ts` (every
  `t('…')` string on cashier screens has an Arabic translation; RTL/LTR by role;
  server error translation), `format.test.ts` additions (business "today" at the 08:00
  cutoff, period ranges, Arabic-digit normalising), updated dashboard and cache tests.

## Migration

- Applied to `christo_cafe_test` first (e2e suite), then to the live database after a
  verified backup. The migration only adds tables, columns, indexes and enum values.

## Browser tests (isolated copy)

Environment: `christo_cafe_ui_test` restored from the verified live backup
`manual-20261210-015900`, API on 3199 and web on 5899, three generated test accounts
(admin, morning cashier, night cashier). The test database was dropped afterwards; the
live servers on 3100/5800 were not touched by the tests.

| Area | Checked | Result |
| --- | --- | --- |
| Admin language | Menu, Overview, Expenses, Inventory, Suppliers, Reports, Products, Shifts in English, `dir="ltr"` | Pass |
| Cashier language | Dashboard, POS, cart, payment, receipt, sales history, shift history, shift dialogs in Egyptian Arabic, `lang="ar-EG" dir="rtl"` | Pass |
| Overview | KPIs, comparison, charts, Morning vs Night, insights render with real data | Pass |
| Expenses | Add (Arabic description, linked to the open shift), delete with required reason (Cancel stays enabled, Delete disabled until a reason is typed), totals drop after delete | Pass |
| Inventory | Add item (10 L × EGP 40 → value EGP 400), stock out 8 L (preview "After this movement: 2 L"), Low-stock status, both movements in history | Pass |
| Suppliers & purchases | Add supplier with supplied materials, receive purchase (5 L × EGP 46 = EGP 230), search "Ice Cream" finds the supplier, purchase listed | Pass |
| Reports | Period label, financial summary with formulas, purchases (EGP 630 = 400 opening stock + 230 invoice) shown separately with expenses EGP 0, CSV export (file name, title, period, UTC range, export time, filters) | Pass after fixes below |
| POS cart | 1366×768, 18 lines: list scrolls inside the cart, Complete sale button fully visible before and while scrolling (bottom at 681–682 px of 768) | Pass after fix below |
| Sale | Cash sale of 18 items, EGP 995, synced, Arabic receipt (shift 14, receipt #1) | Pass |
| Opening cash | Entered as ٥٠٠ (Arabic digits), recorded as EGP 500.00 | Pass after fix below |
| Sales history | Filters, totals, receipt details panel in Arabic (cashier) and English (admin). Cashier-only scoping is proven by the e2e suite (another cashier sees 0 records, no cost fields) | Pass |
| Shift history | Morning row (cashier) and Night row (night cashier) types and colours; admin details panel with finance, uncosted note, payments, top products, activity, receipts | Pass |
| Close shift | In-app confirmation, then the Arabic sign-out reminder | Pass |
| Products | Search by Arabic name, category list, "Missing price" filter (73), Cost data column | Pass |
| Permissions (cashier session) | `/api/admin/expenses`, `/inventory`, `/suppliers`, `/products`, `/users`, `/reports/analytics`, POST expense, another cashier's shift summary → 403; `/api/returns` → 404 | Pass |

## Bugs found by browser testing and fixed

1. **Period filters started a day early between 08:00 and 16:00 Cairo time.**
   `businessToday()` subtracted 8 hours on top of `cairoDate()`, which already applies
   the 08:00 cutoff, so "Today" was yesterday and "This month" missed today. Fixed in
   `apps/web/src/lib/format.ts`; regression tests added.
2. **POS checkout partly below the fold.** The cart started under the page header
   while its height assumed it started at the top. The cart height is now fitted to
   the space below its top edge (`useViewportFitHeight` in `pos-page.tsx`).
3. **Opening cash rejected Arabic digits.** Added `normalizeDigits()`; the field also
   selects its "0" on focus so typing replaces it.
4. **CSV wrote count changes as `'+1` text.** Changes are now plain numbers.
5. **Cashier top bar showed the shift name in English.** Now translated.

## Live application

- Backup `manual-20261210-015900` created and verified before restarting.
- Restarted with `Stop-ChristoCafe.ps1` / `Start-ChristoCafe.ps1`; both servers
  healthy; `/api/health` 200; new routes answer 401 without a session; `/api/returns`
  404; the web server serves the rebuilt bundle.
- The open live shift #13 and its sale were left untouched.

## Not tested

- Physical receipt printing.
- New admin pages with the server stopped (they require the server).
- Tablet/mobile widths for the new admin pages (layouts are responsive but were only
  checked at desktop sizes).
