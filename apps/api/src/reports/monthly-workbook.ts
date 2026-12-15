import ExcelJS from 'exceljs';
import { Prisma, type PrismaClient } from '@prisma/client';
import { cairoBusinessDayBounds, cairoDate } from '@christo-cafe/contracts';
import { drawerReconciliation } from '../business/analytics.service';
import { minor, shiftTypeOf } from '../business/finance';

/**
 * The monthly Excel file: one workbook per business month (day 1 at 08:00 until day 1 of the next
 * month at 08:00, Cairo time) with everything that happened in it, written in Arabic so it can be
 * read months later without the application: summary, every day, products, expenses, shifts,
 * receipts, purchases and the stock position.
 */

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MONEY = '#,##0.00';
const QUANTITY = '#,##0.###';
const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF20342D' } };
const TITLE_FONT: Partial<ExcelJS.Font> = { bold: true, size: 15, color: { argb: 'FF20342D' } };
const TOTAL_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1ECE2' } };

type Db = Pick<PrismaClient, 'sale' | 'expense' | 'purchase' | 'shift' | 'stockMovement' | 'inventoryItem'>;

type Column = { header: string; width: number; format?: 'money' | 'quantity' | 'percent' };

const cairoTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const cairoDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });

function egp(amountMinor: number | null | undefined): number {
  return Math.round(amountMinor ?? 0) / 100;
}

function timeText(value: Date): string {
  return cairoTime.format(value);
}

function dayText(value: Date): string {
  return cairoDay.format(value);
}

function paymentText(method: string | null | undefined): string {
  if (method === 'CASH') return 'كاش';
  if (method === 'INSTAPAY') return 'إنستاباي';
  return 'غير محدد';
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

function weekday(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return AR_DAYS[new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay()]!;
}

export function monthLabel(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return `${AR_MONTHS[monthNumber! - 1]} ${year}`;
}

/** Business-month bounds: from day 1 at 08:00 to day 1 of the next month at 08:00 (Cairo). */
export function businessMonthRange(month: string): { from: Date; to: Date; firstDay: string; nextFirstDay: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Month must use YYYY-MM format');
  const firstDay = `${month}-01`;
  const [year, monthNumber] = month.split('-').map(Number);
  const nextFirstDay = monthNumber === 12 ? `${year! + 1}-01-01` : `${year}-${String(monthNumber! + 1).padStart(2, '0')}-01`;
  return { from: cairoBusinessDayBounds(firstDay).from, to: cairoBusinessDayBounds(nextFirstDay).from, firstDay, nextFirstDay };
}

export function previousMonth(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return monthNumber === 1 ? `${year! - 1}-12` : `${year}-${String(monthNumber! - 1).padStart(2, '0')}`;
}

/** The business month that a moment belongs to (08:00 cut-off). */
export function businessMonthOf(value: Date): string {
  return cairoDate(value).slice(0, 7);
}

export function workbookFileName(month: string): string {
  return `CHRISTO-CAFE-${month}.xlsx`;
}

function addSheet(workbook: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  return workbook.addWorksheet(name, { views: [{ rightToLeft: true }], properties: { defaultRowHeight: 18 } });
}

function writeTitle(sheet: ExcelJS.Worksheet, title: string, subtitle: string, span: number): void {
  sheet.mergeCells(1, 1, 1, Math.max(span, 2));
  const titleCell = sheet.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = TITLE_FONT;
  sheet.mergeCells(2, 1, 2, Math.max(span, 2));
  const subtitleCell = sheet.getCell(2, 1);
  subtitleCell.value = subtitle;
  subtitleCell.font = { size: 10, color: { argb: 'FF6B6B6B' } };
}

/** Writes a table starting at `startRow` and returns the next free row. */
function writeTable(
  sheet: ExcelJS.Worksheet,
  startRow: number,
  columns: Column[],
  rows: Array<Array<string | number | null>>,
  totals?: Array<string | number | null>,
  options: { freeze?: boolean; filter?: boolean } = {},
): number {
  columns.forEach((column, index) => {
    const sheetColumn = sheet.getColumn(index + 1);
    sheetColumn.width = Math.max(sheetColumn.width ?? 0, column.width);
  });
  const header = sheet.getRow(startRow);
  columns.forEach((column, index) => {
    const cell = header.getCell(index + 1);
    cell.value = column.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  header.height = 24;
  let rowNumber = startRow + 1;
  const writeRow = (values: Array<string | number | null>, total = false) => {
    const row = sheet.getRow(rowNumber);
    values.forEach((value, index) => {
      const cell = row.getCell(index + 1);
      cell.value = value === null ? '' : value;
      const format = columns[index]?.format;
      if (typeof value === 'number') {
        if (format === 'money') cell.numFmt = MONEY;
        else if (format === 'quantity') cell.numFmt = QUANTITY;
        else if (format === 'percent') cell.numFmt = '0.0%';
      }
      if (total) {
        cell.font = { bold: true };
        cell.fill = TOTAL_FILL;
      }
    });
    rowNumber += 1;
  };
  for (const values of rows) writeRow(values);
  if (!rows.length) {
    sheet.getCell(rowNumber, 1).value = 'لا يوجد بيانات في هذه الفترة';
    sheet.getCell(rowNumber, 1).font = { italic: true, color: { argb: 'FF6B6B6B' } };
    rowNumber += 1;
  }
  if (totals) writeRow(totals, true);
  if (options.freeze) sheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: startRow }];
  if (options.filter && rows.length) {
    sheet.autoFilter = { from: { row: startRow, column: 1 }, to: { row: startRow + rows.length, column: columns.length } };
  }
  return rowNumber + 1;
}

function sum<T>(items: T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

/** A sale line counts towards profit only when its cost was known when it was sold. */
function isCosted(line: { lineCostMinor: Prisma.Decimal | null }): boolean {
  return line.lineCostMinor !== null && line.lineCostMinor.gt(0);
}

export async function buildMonthlyWorkbook(db: Db, month: string, now = new Date()): Promise<ExcelJS.Workbook> {
  const range = businessMonthRange(month);
  const inRange = { gte: range.from, lt: range.to };
  const [sales, expenses, purchases, shifts, stockIns, inventory] = await Promise.all([
    db.sale.findMany({
      where: { occurredAt: inRange },
      orderBy: { occurredAt: 'asc' },
      include: {
        lines: { include: { product: { select: { category: { select: { name: true } } } } } },
        user: { select: { displayName: true } },
        shift: { select: { shiftNumber: true } },
      },
    }),
    db.expense.findMany({
      where: { occurredAt: inRange, deletedAt: null },
      orderBy: { occurredAt: 'asc' },
      include: {
        category: { select: { name: true } },
        user: { select: { displayName: true } },
        shift: { select: { shiftNumber: true } },
      },
    }),
    db.purchase.findMany({
      where: { receivedAt: inRange },
      orderBy: { receivedAt: 'asc' },
      include: {
        supplier: { select: { name: true } },
        lines: { include: { inventoryItem: { select: { name: true } } } },
      },
    }),
    db.shift.findMany({
      where: { openedAt: inRange },
      orderBy: { openedAt: 'asc' },
      include: {
        openUser: { select: { username: true, displayName: true } },
        sales: { select: { paymentMethod: true, totalMinor: true } },
        expenses: { where: { deletedAt: null }, select: { paymentMethod: true, amountMinor: true } },
      },
    }),
    db.stockMovement.findMany({
      where: { occurredAt: inRange, source: 'STOCK_IN', unitCostMinor: { not: null } },
      orderBy: { occurredAt: 'asc' },
      include: { inventoryItem: { select: { name: true, unit: true } } },
    }),
    db.inventoryItem.findMany({ where: { active: true }, orderBy: [{ category: 'asc' }, { name: 'asc' }] }),
  ]);

  // ------------------------------------------------------------------ figures
  const allLines = sales.flatMap((sale) => sale.lines);
  const revenueMinor = sum(sales, (sale) => sale.totalMinor);
  const cogsMinor = minor(allLines.filter(isCosted).reduce((total, line) => total.plus(line.lineCostMinor!), new Prisma.Decimal(0)));
  // Every sale counts at its sold price; an item without a recorded cost costs 0.
  const grossProfitMinor = revenueMinor - cogsMinor;
  const expensesMinor = sum(expenses, (expense) => expense.amountMinor);
  const netMinor = grossProfitMinor - expensesMinor;
  const byMethod = (method: string | null) => sum(sales.filter((sale) => sale.paymentMethod === method), (sale) => sale.totalMinor);
  const purchaseValue = (purchase: (typeof purchases)[number]) => sum(purchase.lines, (line) => minor(line.quantity.mul(line.unitCostMinor)));
  const purchasesMinor = sum(purchases, purchaseValue) + sum(stockIns, (movement) => minor(movement.quantityDelta.mul(movement.unitCostMinor!)));

  type Day = { date: string; orders: number; revenue: number; cash: number; instapay: number; other: number; costedRevenue: number; cogs: number; expenses: number };
  const days = new Map<string, Day>();
  for (let date = range.firstDay; date < range.nextFirstDay; date = addDays(date, 1)) {
    days.set(date, { date, orders: 0, revenue: 0, cash: 0, instapay: 0, other: 0, costedRevenue: 0, cogs: 0, expenses: 0 });
  }
  for (const sale of sales) {
    const day = days.get(cairoDate(sale.occurredAt));
    if (!day) continue;
    day.orders += 1;
    day.revenue += sale.totalMinor;
    if (sale.paymentMethod === 'CASH') day.cash += sale.totalMinor;
    else if (sale.paymentMethod === 'INSTAPAY') day.instapay += sale.totalMinor;
    else day.other += sale.totalMinor;
    for (const line of sale.lines.filter(isCosted)) {
      day.costedRevenue += line.lineTotalMinor;
      day.cogs += Number(line.lineCostMinor);
    }
  }
  for (const expense of expenses) {
    const day = days.get(cairoDate(expense.occurredAt));
    if (day) day.expenses += expense.amountMinor;
  }
  const dayRows = [...days.values()];
  const bestDay = [...dayRows].sort((a, b) => b.revenue - a.revenue)[0];

  type ProductRow = { name: string; category: string; quantity: number; revenue: number; costedRevenue: number; cogs: number; uncosted: number };
  const products = new Map<string, ProductRow>();
  for (const line of allLines) {
    const key = `${line.productId}`;
    const row = products.get(key) ?? { name: line.productNameSnapshot, category: line.product.category?.name ?? 'بدون قسم', quantity: 0, revenue: 0, costedRevenue: 0, cogs: 0, uncosted: 0 };
    row.quantity += Number(line.quantity);
    row.revenue += line.lineTotalMinor;
    if (isCosted(line)) {
      row.costedRevenue += line.lineTotalMinor;
      row.cogs += Number(line.lineCostMinor);
    } else {
      row.uncosted += line.lineTotalMinor;
    }
    products.set(key, row);
  }
  const productRows = [...products.values()].sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CHRISTO CAFE';
  workbook.created = now;
  workbook.modified = now;
  const label = monthLabel(month);
  const period = `من ${range.firstDay} الساعة 8 صباحاً إلى ${range.nextFirstDay} الساعة 8 صباحاً (توقيت القاهرة) · آخر تحديث ${dayText(now)} ${timeText(now)}`;

  // ------------------------------------------------------------------ 1. summary
  const summary = addSheet(workbook, 'الملخص');
  writeTitle(summary, `CHRISTO CAFE — ملخص شهر ${label}`, period, 3);
  summary.getColumn(1).width = 44;
  summary.getColumn(2).width = 20;
  summary.getColumn(3).width = 60;
  const summaryRows: Array<[string, number | string, string, ('money' | 'count')?]> = [
    ['إجمالي المبيعات', egp(revenueMinor), 'كل الفواتير المدفوعة في الشهر', 'money'],
    ['عدد الفواتير', sales.length, '', 'count'],
    ['متوسط الفاتورة', egp(sales.length ? revenueMinor / sales.length : 0), '', 'money'],
    ['مبيعات كاش', egp(byMethod('CASH')), '', 'money'],
    ['مبيعات إنستاباي', egp(byMethod('INSTAPAY')), '', 'money'],
    ...(byMethod(null) ? [['مبيعات بدون طريقة دفع', egp(byMethod(null)), 'فواتير قديمة اتسجلت قبل إضافة طريقة الدفع', 'money'] as [string, number, string, 'money']] : []),
    ['تكلفة البضاعة المباعة', egp(cogsMinor), 'تكلفة الخامات للأصناف اللي ليها تكلفة متسجلة (الصنف اللي ملوش تكلفة تكلفته صفر)', 'money'],
    ['مجمل الربح', egp(grossProfitMinor), 'إجمالي المبيعات − تكلفة البضاعة المباعة', 'money'],
    ['المصروفات', egp(expensesMinor), `${expenses.length} مصروف (فواتير، نظافة، صيانة ...)`, 'money'],
    ['صافي الربح', egp(netMinor), 'مجمل الربح − المصروفات', 'money'],
    ['مشتريات مخزون (للعلم)', egp(purchasesMinor), 'مش بتتخصم من الربح، لأن تكلفتها بتتحسب لما الصنف يتباع', 'money'],
  ];
  let row = 4;
  for (const [name, value, note, format] of summaryRows) {
    const current = summary.getRow(row);
    current.getCell(1).value = name;
    current.getCell(1).font = { bold: true };
    current.getCell(2).value = value;
    if (format === 'money') current.getCell(2).numFmt = MONEY;
    current.getCell(3).value = note;
    current.getCell(3).font = { size: 10, color: { argb: 'FF6B6B6B' } };
    if (name === 'صافي الربح' || name === 'إجمالي المبيعات') {
      current.getCell(1).fill = TOTAL_FILL;
      current.getCell(2).fill = TOTAL_FILL;
      current.getCell(2).font = { bold: true, color: { argb: netMinor < 0 && name === 'صافي الربح' ? 'FFB42318' : 'FF20342D' } };
    }
    row += 1;
  }
  row += 1;
  const highlights: Array<[string, string]> = [
    ['أعلى يوم مبيعات', bestDay && bestDay.revenue > 0 ? `${bestDay.date} (${weekday(bestDay.date)}) — ${egp(bestDay.revenue).toFixed(2)} ج.م` : '—'],
    ['أكثر صنف اتباع', productRows[0] ? `${productRows[0].name} — ${productRows[0].quantity} قطعة` : '—'],
    ['عدد الورديات', String(shifts.length)],
    ['عدد أيام الشغل', String(dayRows.filter((day) => day.orders > 0).length)],
  ];
  for (const [name, value] of highlights) {
    summary.getCell(row, 1).value = name;
    summary.getCell(row, 1).font = { bold: true };
    summary.getCell(row, 2).value = value;
    summary.mergeCells(row, 2, row, 3);
    row += 1;
  }
  row += 1;
  summary.getCell(row, 1).value = 'كل المبالغ بالجنيه المصري. اليوم في الكافيه بيبدأ الساعة 8 الصبح ويخلص 8 الصبح اللي بعده.';
  summary.getCell(row, 1).font = { size: 10, italic: true, color: { argb: 'FF6B6B6B' } };
  summary.mergeCells(row, 1, row, 3);

  // ------------------------------------------------------------------ 2. days
  const daysSheet = addSheet(workbook, 'الأيام');
  writeTitle(daysSheet, `المبيعات والمصروفات يوم بيوم — ${label}`, period, 11);
  writeTable(daysSheet, 4, [
    { header: 'التاريخ', width: 13 }, { header: 'اليوم', width: 11 }, { header: 'عدد الفواتير', width: 11 },
    { header: 'المبيعات', width: 13, format: 'money' }, { header: 'كاش', width: 12, format: 'money' },
    { header: 'إنستاباي', width: 12, format: 'money' }, { header: 'تكلفة البضاعة', width: 13, format: 'money' },
    { header: 'مجمل الربح', width: 13, format: 'money' }, { header: 'المصروفات', width: 12, format: 'money' },
    { header: 'صافي اليوم', width: 13, format: 'money' }, { header: 'متوسط الفاتورة', width: 13, format: 'money' },
  ], dayRows.map((day) => [
    day.date, weekday(day.date), day.orders, egp(day.revenue), egp(day.cash), egp(day.instapay), egp(day.cogs),
    egp(day.revenue - day.cogs), egp(day.expenses), egp(day.revenue - day.cogs - day.expenses),
    egp(day.orders ? day.revenue / day.orders : 0),
  ]), [
    'الإجمالي', '', sales.length, egp(revenueMinor), egp(byMethod('CASH')), egp(byMethod('INSTAPAY')), egp(cogsMinor),
    egp(grossProfitMinor), egp(expensesMinor), egp(netMinor), egp(sales.length ? revenueMinor / sales.length : 0),
  ], { freeze: true });

  // ------------------------------------------------------------------ 3. products
  const productsSheet = addSheet(workbook, 'الأصناف');
  writeTitle(productsSheet, `الأصناف المباعة (الأكثر مبيعاً أولاً) — ${label}`, period, 8);
  writeTable(productsSheet, 4, [
    { header: 'الترتيب', width: 8 }, { header: 'الصنف', width: 30 }, { header: 'القسم', width: 16 },
    { header: 'الكمية', width: 10, format: 'quantity' }, { header: 'المبيعات', width: 13, format: 'money' },
    { header: 'التكلفة', width: 12, format: 'money' }, { header: 'الربح', width: 12, format: 'money' },
    { header: 'نسبة من المبيعات', width: 14, format: 'percent' },
  ], productRows.map((product, index) => [
    index + 1, product.name, product.category, product.quantity, egp(product.revenue),
    egp(product.cogs),
    egp(product.revenue - product.cogs),
    revenueMinor ? product.revenue / revenueMinor : 0,
  ]), ['', 'الإجمالي', '', sum(productRows, (product) => product.quantity), egp(revenueMinor), egp(cogsMinor), egp(grossProfitMinor), revenueMinor ? 1 : 0],
  { freeze: true, filter: true });

  // ------------------------------------------------------------------ 4. expenses
  const expensesSheet = addSheet(workbook, 'المصروفات');
  writeTitle(expensesSheet, `المصروفات — ${label}`, period, 8);
  const byCategory = new Map<string, { count: number; amount: number }>();
  for (const expense of expenses) {
    const name = expense.category?.name ?? 'بدون نوع';
    const current = byCategory.get(name) ?? { count: 0, amount: 0 };
    current.count += 1;
    current.amount += expense.amountMinor;
    byCategory.set(name, current);
  }
  const next = writeTable(expensesSheet, 4, [
    { header: 'نوع المصروف', width: 22 }, { header: 'العدد', width: 9 }, { header: 'المبلغ', width: 14, format: 'money' },
    { header: 'النسبة من المصروفات', width: 16, format: 'percent' },
  ], [...byCategory.entries()].sort((a, b) => b[1].amount - a[1].amount).map(([name, value]) => [
    name, value.count, egp(value.amount), expensesMinor ? value.amount / expensesMinor : 0,
  ]), ['الإجمالي', expenses.length, egp(expensesMinor), expensesMinor ? 1 : 0]);
  expensesSheet.getCell(next, 1).value = 'كل المصروفات بالتفصيل';
  expensesSheet.getCell(next, 1).font = { bold: true, size: 12 };
  writeTable(expensesSheet, next + 1, [
    { header: 'التاريخ', width: 22 }, { header: 'الوقت', width: 9 }, { header: 'نوع المصروف', width: 16 },
    { header: 'البيان', width: 40 }, { header: 'المبلغ', width: 14, format: 'money' }, { header: 'طريقة الدفع', width: 12 },
    { header: 'الوردية', width: 9 }, { header: 'سجّله', width: 16 },
  ], expenses.map((expense) => [
    cairoDate(expense.occurredAt), timeText(expense.occurredAt), expense.category?.name ?? 'بدون نوع', expense.description,
    egp(expense.amountMinor), paymentText(expense.paymentMethod), expense.shift ? `#${expense.shift.shiftNumber}` : '—', expense.user.displayName,
  ]), ['الإجمالي', '', '', '', egp(expensesMinor), '', '', '']);

  // ------------------------------------------------------------------ 5. shifts
  const shiftsSheet = addSheet(workbook, 'الورديات');
  writeTitle(shiftsSheet, `الورديات وحساب الدرج — ${label}`, period, 13);
  const shiftRows = shifts.map((shift) => {
    const payments = (['CASH', 'INSTAPAY', null] as const).map((method) => ({
      paymentMethod: method,
      _sum: { totalMinor: sum(shift.sales.filter((sale) => sale.paymentMethod === method), (sale) => sale.totalMinor) },
    }));
    const cash = drawerReconciliation(shift.openingCashMinor, payments, shift.expenses);
    const type = shiftTypeOf({ username: shift.openUser.username, shiftName: shift.shiftName, openedAt: shift.openedAt });
    return [
      `#${shift.shiftNumber}`, type === 'MORNING' ? 'صباحي' : 'مسائي', shift.openUser.displayName,
      `${cairoDate(shift.openedAt)} ${timeText(shift.openedAt)}`, shift.closedAt ? `${dayText(shift.closedAt)} ${timeText(shift.closedAt)}` : 'لسه مفتوحة',
      shift.sales.length, egp(sum(shift.sales, (sale) => sale.totalMinor)), egp(cash.openingCashMinor), egp(cash.cashSalesMinor),
      egp(cash.cashExpensesMinor), egp(cash.expectedCashAfterExpensesMinor), egp(cash.instapaySalesMinor), egp(cash.expectedInstapayMinor),
    ];
  });
  writeTable(shiftsSheet, 4, [
    { header: 'الوردية', width: 9 }, { header: 'النوع', width: 9 }, { header: 'الكاشير', width: 16 },
    { header: 'فتحت', width: 18 }, { header: 'اتقفلت', width: 18 }, { header: 'الفواتير', width: 9 },
    { header: 'المبيعات', width: 13, format: 'money' }, { header: 'النقدية الافتتاحية', width: 14, format: 'money' },
    { header: 'مبيعات كاش', width: 13, format: 'money' }, { header: 'مصروفات كاش', width: 13, format: 'money' },
    { header: 'المتوقع في الدرج', width: 15, format: 'money' }, { header: 'مبيعات إنستاباي', width: 14, format: 'money' },
    { header: 'المتوقع في إنستاباي', width: 15, format: 'money' },
  ], shiftRows, undefined, { freeze: true });

  // ------------------------------------------------------------------ 6. receipts
  const receiptsSheet = addSheet(workbook, 'الفواتير');
  writeTitle(receiptsSheet, `كل الفواتير — ${label}`, period, 11);
  writeTable(receiptsSheet, 4, [
    { header: 'التاريخ', width: 12 }, { header: 'الوقت', width: 8 }, { header: 'الوردية', width: 9 }, { header: 'رقم الفاتورة', width: 11 },
    { header: 'الكاشير', width: 14 }, { header: 'الأصناف', width: 50 }, { header: 'النوع', width: 10 }, { header: 'الترابيزة', width: 9 },
    { header: 'اسم العميل', width: 16 }, { header: 'طريقة الدفع', width: 11 }, { header: 'الإجمالي', width: 12, format: 'money' },
  ], sales.map((sale) => [
    cairoDate(sale.occurredAt), timeText(sale.occurredAt), `#${sale.shift.shiftNumber}`, sale.receiptNumber, sale.user.displayName,
    sale.lines.map((line) => `${Number(line.quantity)}× ${line.productNameSnapshot}${line.optionNameSnapshot ? ` (${line.optionNameSnapshot})` : ''}`).join('، '),
    sale.orderType === 'DINE_IN' ? 'صالة' : 'تيك أواي', sale.tableNumber ?? null, sale.customerName ?? '', paymentText(sale.paymentMethod), egp(sale.totalMinor),
  ]), ['الإجمالي', '', '', sales.length, '', '', '', '', '', '', egp(revenueMinor)], { freeze: true, filter: true });

  // ------------------------------------------------------------------ 7. purchases
  const purchasesSheet = addSheet(workbook, 'المشتريات');
  writeTitle(purchasesSheet, `مشتريات المخزون — ${label}`, 'المشتريات بتزود المخزون، ومش بتتحسب مصروف عشان متتحسبش مرتين.', 9);
  const purchaseRows: Array<Array<string | number | null>> = [];
  for (const purchase of purchases) {
    for (const line of purchase.lines) {
      purchaseRows.push([
        cairoDate(purchase.receivedAt), purchase.supplier.name, line.inventoryItem.name, Number(line.quantity), line.unitNameSnapshot,
        egp(Number(line.unitCostMinor)), egp(minor(line.quantity.mul(line.unitCostMinor))), purchase.reference ?? '', purchase.notes ?? '',
      ]);
    }
  }
  for (const movement of stockIns) {
    purchaseRows.push([
      cairoDate(movement.occurredAt), 'إضافة مخزون يدوي', movement.inventoryItem.name, Number(movement.quantityDelta), movement.inventoryItem.unit,
      egp(Number(movement.unitCostMinor)), egp(minor(movement.quantityDelta.mul(movement.unitCostMinor!))), '', movement.reason ?? '',
    ]);
  }
  writeTable(purchasesSheet, 4, [
    { header: 'التاريخ', width: 12 }, { header: 'المورد', width: 22 }, { header: 'الخامة', width: 24 }, { header: 'الكمية', width: 10, format: 'quantity' },
    { header: 'الوحدة', width: 9 }, { header: 'سعر الوحدة', width: 12, format: 'money' }, { header: 'الإجمالي', width: 13, format: 'money' },
    { header: 'رقم الفاتورة', width: 14 }, { header: 'ملاحظات', width: 28 },
  ], purchaseRows, ['الإجمالي', '', '', '', '', '', egp(purchasesMinor), '', ''], { freeze: true, filter: true });

  // ------------------------------------------------------------------ 8. stock position
  const stockSheet = addSheet(workbook, 'المخزون');
  writeTitle(stockSheet, 'رصيد المخزون', `الرصيد وقت تحديث الملف: ${dayText(now)} ${timeText(now)}`, 8);
  writeTable(stockSheet, 4, [
    { header: 'الخامة', width: 26 }, { header: 'القسم', width: 14 }, { header: 'الكمية', width: 11, format: 'quantity' },
    { header: 'الوحدة', width: 9 }, { header: 'حد الطلب', width: 10, format: 'quantity' }, { header: 'الحالة', width: 12 },
    { header: 'متوسط السعر', width: 12, format: 'money' }, { header: 'قيمة المخزون', width: 13, format: 'money' },
  ], inventory.map((item) => {
    const status = item.quantityOnHand.lte(0) ? 'خلصت' : item.reorderThreshold.gt(0) && item.quantityOnHand.lte(item.reorderThreshold) ? 'قربت تخلص' : 'كويس';
    return [
      item.name, item.category ?? '', Number(item.quantityOnHand), item.unit, Number(item.reorderThreshold), status,
      item.averageUnitCostMinor ? egp(Number(item.averageUnitCostMinor)) : null,
      item.averageUnitCostMinor && item.quantityOnHand.gt(0) ? egp(minor(item.quantityOnHand.mul(item.averageUnitCostMinor))) : null,
    ];
  }), undefined, { freeze: true, filter: true });

  return workbook;
}

export async function monthlyWorkbookBuffer(db: Db, month: string, now = new Date()): Promise<Buffer> {
  const workbook = await buildMonthlyWorkbook(db, month, now);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
