# CHRISTO CAFE V2 — Changelog

Version 2 is a business-management upgrade of the existing app. It uses the same stack
(pnpm, NestJS 11, Prisma 6, PostgreSQL 16, React 19 + Vite 7), the same ports
(web `localhost:5800`, API `127.0.0.1:3100`), the same database and the same start/stop
scripts. Nothing was deleted from the database. See
[V2_IMPLEMENTATION_REPORT.md](./V2_IMPLEMENTATION_REPORT.md) for the details and
[V2_TEST_REPORT.md](./V2_TEST_REPORT.md) for what was tested.

## Database (migration `20261210_v2_expenses_inventory`, additive only)

- New tables `ExpenseCategory` (seeded: Supplies, Utilities, Maintenance, Cleaning,
  Transportation, Equipment, Other) and `Expense` (amount, category, description,
  payment method, date/time, optional shift, recorded by, soft-delete fields
  `deletedAt` / `deletedBy` / `deleteReason`).
- New stock movement sources `STOCK_IN` and `STOCK_OUT`.
- New optional columns: `InventoryItem.category`, `InventoryItem.notes`,
  `Supplier.suppliedItems`, `Purchase.notes`.
- No column, table, enum value or row was removed. Historical `ReturnRecord` /
  `ReturnLine` data is kept and still included in backups.

## Languages

- Administrator screens are in English.
- Cashier screens (Morning and Night accounts) are in Egyptian Arabic, right-to-left:
  menu, dashboard, POS, cart, payment, receipt, sales history, shift history, shift
  dialogs, period filters and server error messages. Products keep their own names.
- The sign-in page is bilingual.

## New and redesigned pages

| Page | Who | What changed |
| --- | --- | --- |
| Overview (`/`) | Admin | New analytics dashboard: Today / Yesterday / This week / This month / Last month / Custom, KPIs with comparison, sales trend, sales by hour, payment and category donuts, best sellers, Morning vs Night, insights. |
| Dashboard (`/`) | Cashier | Arabic greeting, current shift card, shift KPIs, top items. |
| Point of sale | Both | Cart is a fixed-width column with its own scroll area; the payment, total and **Complete sale** footer always stays on screen. Close-shift uses an in-app confirmation instead of a browser pop-up. |
| Sales history | Both | Search, period/payment/shift filters, server-side paging, receipt details panel, reprint. Cashiers see only their own receipts. |
| Shift history | Both | Morning/Night type with coloured rows, search and type filter, details panel (finance, payments, top products, activity timeline, receipts). Admins also see gross profit, expenses and result. |
| Expenses | Admin | New. Add/edit, search, period/category/shift filters, soft delete with a required reason, "Show deleted", audit history, manageable categories. |
| Sales reports | Admin | Rebuilt: financial summary with documented formulas and comparison, trend, time analysis, payments, expenses by category, categories, product rankings, products missing cost data, shift analysis, inventory consumption, insights; filters for product, category, shift, cashier, payment; CSV export and print. |
| Products | Admin | Search by name, SKU or ID, category filter, status filter (active / inactive / missing price / no cost data), "Cost data" column, category selector in the form. |
| Inventory | Admin | Redesigned without supplier fields: KPIs, search/category/status filters, units list, add item, stock in / stock out / count adjustment with the resulting quantity shown before saving, movement history with filters. |
| Suppliers & purchases | Admin | Search (including materials supplied, e.g. "Ice Cream"), supplier details panel with purchase history, activate/deactivate, record purchase with per-line unit and price, purchase list with filters. Purchases are never counted as expenses. |

## Returns

The returns workflow was removed from the interface and the API: the Returns page and
menu item, `/api/returns` and `/api/admin/returns` are gone, and a queued `RETURN` sync
event is rejected with 409. Historical return records stay in the database.

## Finance definitions (one implementation: `apps/api/src/business/finance.ts`)

- Revenue = sum of receipt line totals.
- Costed revenue = revenue of lines whose cost was known when sold.
- Gross profit = costed revenue − cost of goods sold. Sales without cost data are shown
  separately and are not counted as profit; no cost is invented.
- Gross margin = gross profit ÷ costed revenue.
- Net operating result = gross profit − non-deleted expenses.
- Stock purchases = stock received (purchases and stock-in with a unit cost). Shown
  separately and never subtracted, because stock reaches profit through COGS.

## Fixes

- Sales by day in reports now groups by the Cairo business day (08:00 → 08:00);
  previously some late-night sales could fall on the wrong day.
- Period filters: "Today" and "This month" now include the current business day
  between 08:00 and 16:00 (a V2 development bug found during browser testing).
- Cashier opening cash accepts Arabic-Indic digits (٥٠٠).
- CSV export writes changes as plain numbers (no `'+1` text cells).

## Known limitations

- New inventory items are created in one unit; converting between units (for example
  bought in cartons, used in pieces) only applies to items that already had conversions.
- Shift type is derived from the account/shift name (Morning/Night) and, failing that,
  from the opening time; it is not a stored column.
- Expense amounts in the cashier's shift report are visible to administrators only.
