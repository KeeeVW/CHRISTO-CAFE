# CHRISTO CAFE V3 — changelog

V3 makes the app local-only and adds tables with open bills, drawer reconciliation,
cashier drawer expenses, low-stock warnings, a monthly Arabic Excel file and admin
idle sign-out.

## Deploying V3 to the live computer

The source is ready but the live app still runs V2. To switch:

1. Stop CHRISTO CAFE (Stop shortcut).
2. Take a manual backup with the **V2** scripts still in place, and verify it.
3. `corepack pnpm --filter @christo-cafe/contracts build`, then
   `corepack pnpm db:generate`, `corepack pnpm db:migrate`
   (applies `20261213_v3_tables_held_orders`: new tables `HeldOrder`, `AppSetting`,
   columns `Session.lastSeenAt`, `Sale.tableNumber`; no existing data changes).
4. `corepack pnpm build` (API and web).
5. Start CHRISTO CAFE and set the number of tables under **Settings**.

Old backup folders are left as they are; new backups go to `Database\` and `Excel\`
inside the same backup folder.

## Local-only

- Removed the IndexedDB outbox, offline sign-in, provisional receipt numbers, the
  service worker (vite-plugin-pwa) and the "pending sync" screens.
- Every sale, shift opening/closing and expense is saved to the server at once; the
  screen waits for the answer. A retry reuses the same event id, so a sale is never
  recorded twice.
- A red banner shows when the local server cannot be reached.
- A pre-V3 queue left in the browser is sent once when a cashier signs in, then the
  old browser database is deleted. `public/sw.js` removes the old service worker.

## Tables and open bills

- Admin: **Settings → Number of tables** (0–200).
- Cashier (point of sale): **Keep bill open (pay later)** saves the order under a
  customer name and/or table. **Open bills** shows a table grid and the list; picking a
  bill loads it into the cart to add items, save changes, cancel it or take payment.
- Only one open bill per table. Paying marks the bill paid in the same transaction as
  the sale, so it cannot be paid twice.

## Drawer

- Closing a shift shows: opening cash + cash sales = expected before expenses; minus
  cash drawer expenses = expected in the drawer now; InstaPay sales minus InstaPay
  expenses = expected in InstaPay. Open bills are warned about.
- Cashiers record **Drawer expense** during their own shift (cash or InstaPay). The
  admin sees, edits and deletes them under Expenses. The same figures appear in shift
  reports and shift history.

## Monthly Excel (Arabic, right-to-left)

`CHRISTO-CAFE-YYYY-MM.xlsx`, business month = 1st 08:00 to next 1st 08:00 Cairo time.
Sheets: الملخص (summary: sales, cost, gross profit, expenses, net profit, purchases),
الأيام (per day), الأصناف (items), المصروفات (by category and every expense), الورديات
(shifts with expected drawer), الفواتير (receipts), المشتريات (purchases), المخزون
(stock). Written by every backup for the previous and current month, and downloadable
from **Reports → Monthly Excel file**. If the file is open in Excel, a
`… (جديد).xlsx` copy is written instead.

## Backups

- `Database\<run>\christo-cafe.dump` + `manifest.json` (row counts for 23 tables).
- Keeps every copy from the last 14 days, then one per day up to 6 months, then one
  per month. Only folders with a manifest are ever removed.
- Optional second copy: `CHRISTO_CAFE_BACKUP_MIRROR_DIR`.
- The CSV exporter (`Export-ChristoCafeData.cjs`) was removed.
- Until the application is rebuilt (step 4 above), backups still make and verify the
  database copy but print a warning and skip the row counts and the Excel files.

## Direct receipt printing and cash drawer

- **Settings → Receipt printer**: choose the Windows printer queue (for example the
  Xprinter XP-S200M, 80 mm, ESC/POS), paper width, and whether the cash drawer opens.
  **Print test page** and **Test cash drawer** check the setup.
- When a printer is chosen, **Print** in the receipt window sends the receipt straight to
  it (no Windows print window), cuts the paper, opens the drawer and closes the window.
- The receipt is drawn by the browser as a black-and-white image, so Arabic prints
  exactly as on screen. The API sends it as raw ESC/POS through the Windows spooler
  (`apps/api/src/printing`).
- The drawer opens once per sale, on the first print of a just-completed sale; reprints
  from history never open it. Each print and drawer opening is in the audit log.
- If printing fails, the window stays open with the reason and offers the Windows print
  window instead. With no printer chosen, printing works as before.
- The printer's Windows driver must be installed on the computer it is plugged into.

## Profit

- Gross profit = all sales − recorded cost. A product without a cost counts at the full
  price it was sold for (cost 0). Applies to reports, shift reports and the Excel file.

## Other

- Low stock: items out of stock or at/below their reorder level, with the remaining
  quantity, on the cashier home page and the admin overview.
- Clock check: a warning when Windows time is earlier than the latest recorded sale or
  shift, or when the browser clock differs from the server clock.
- Admin sessions end after 10 minutes without activity (`ADMIN_IDLE_MINUTES`), with a
  one-minute warning. Cashier sessions are unchanged.
- Purchases can be edited (quantity, unit, cost); stock moves by the difference and the
  change is audited. Inventory items have an editable purchase price.
- Editing a product price keeps its options (sizes) and their ids.
- A sale is recorded at the price the customer was charged; differences from the
  current price are kept in the audit log.
- Shift lists are capped (`?limit`), receipts show the table.

## Tests

API unit 33, API integration 39 (new `test/v3-business.e2e-spec.ts`, 11 cases), web 83 —
all on the isolated `christo_cafe_test` database. The backup and restore-verify scripts
were run against the test database, and the main flows were clicked through in a test
copy on ports 3199/5899.
