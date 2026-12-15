import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { analyticsQuerySchema, type AnalyticsQuery } from '@christo-cafe/contracts';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import {
  emptyFinanceInput,
  minor,
  percentChange,
  percentOf,
  shiftTypeOf,
  summarizeFinance,
  type FinanceInput,
  type FinanceSummary,
  type ShiftType,
} from './finance';

/** Sale time in Cairo local time (columns store UTC without a zone). */
const LOCAL = Prisma.sql`(s."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Cairo')`;
/** Business date: the café day runs 08:00 → 08:00 Cairo time. */
const BUSINESS_DATE = Prisma.sql`TO_CHAR(${LOCAL} - INTERVAL '8 hours', 'YYYY-MM-DD')`;
/**
 * Date parameter as a UTC timestamp. Columns are `timestamp(3)` holding UTC, while the PostgreSQL
 * server runs on Cairo time, so a bare Date parameter would be compared two hours off.
 */
const utc = (date: Date) => Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
const COSTED = Prisma.sql`(sl."lineCostMinor" IS NOT NULL AND sl."lineCostMinor" > 0)`;
const LINE_SUMS = Prisma.sql`
  COUNT(DISTINCT s."id")::int AS "orders",
  COALESCE(SUM(sl."lineTotalMinor"), 0)::bigint AS "revenue",
  COALESCE(SUM(CASE WHEN ${COSTED} THEN sl."lineTotalMinor" ELSE 0 END), 0)::bigint AS "costedRevenue",
  COALESCE(SUM(CASE WHEN ${COSTED} THEN sl."lineCostMinor" ELSE 0 END), 0)::numeric AS "cogs",
  COALESCE(SUM(sl."quantity"), 0)::numeric AS "quantity"`;
const LINES_FROM = Prisma.sql`
  FROM "SaleLine" sl
  JOIN "Sale" s ON s."id" = sl."saleId"
  LEFT JOIN "Product" p ON p."id" = sl."productId"`;

type LineRow = { orders: number; revenue: bigint; costedRevenue: bigint; cogs: Prisma.Decimal; quantity: Prisma.Decimal };
type Range = { from: Date; to: Date };
type SaleFilters = Omit<AnalyticsQuery, 'from' | 'to' | 'compareFrom' | 'compareTo'>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function egp(amountMinor: number): string {
  return `EGP ${(amountMinor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function hourLabel(hour: number): string {
  const next = (hour + 1) % 24;
  return `${String(hour).padStart(2, '0')}:00–${String(next).padStart(2, '0')}:00`;
}

function lineMetrics(row: LineRow | undefined) {
  return {
    orders: row?.orders ?? 0,
    revenueMinor: minor(row?.revenue),
    costedRevenueMinor: minor(row?.costedRevenue),
    cogsMinor: minor(row?.cogs),
    quantity: Number(row?.quantity ?? 0),
  };
}

function withProfit<T extends { revenueMinor: number; costedRevenueMinor: number; cogsMinor: number }>(row: T) {
  // Every sale counts at its sold price; a line without a recorded cost costs 0.
  const grossProfitMinor: number | null = row.revenueMinor - row.cogsMinor;
  return {
    ...row,
    uncostedRevenueMinor: row.revenueMinor - row.costedRevenueMinor,
    costComplete: row.revenueMinor === row.costedRevenueMinor,
    grossProfitMinor,
    grossMarginPercent: percentOf(grossProfitMinor, row.revenueMinor),
  };
}

/**
 * What should be in the drawer and in InstaPay at the end of a shift.
 * Cash: opening cash + cash sales, then minus expenses paid in cash from the drawer.
 * InstaPay: InstaPay sales minus expenses paid by InstaPay. Expenses without a payment method
 * are not taken from the drawer (for example an administrator paying a bill personally).
 */
export function drawerReconciliation(
  openingCashMinor: number,
  payments: Array<{ paymentMethod: string | null; _sum: { totalMinor: number | null } }>,
  expenses: Array<{ paymentMethod: string | null; amountMinor: number }>,
) {
  const sales = (method: string | null) => payments
    .filter((row) => row.paymentMethod === method)
    .reduce((sum, row) => sum + (row._sum.totalMinor ?? 0), 0);
  const spent = (method: string | null) => expenses
    .filter((expense) => expense.paymentMethod === method)
    .reduce((sum, expense) => sum + expense.amountMinor, 0);
  const cashSalesMinor = sales('CASH');
  const instapaySalesMinor = sales('INSTAPAY');
  const cashExpensesMinor = spent('CASH');
  const instapayExpensesMinor = spent('INSTAPAY');
  const expectedCashBeforeExpensesMinor = openingCashMinor + cashSalesMinor;
  return {
    openingCashMinor,
    cashSalesMinor,
    instapaySalesMinor,
    unspecifiedSalesMinor: sales(null),
    cashExpensesMinor,
    instapayExpensesMinor,
    otherExpensesMinor: spent(null),
    expectedCashBeforeExpensesMinor,
    expectedCashAfterExpensesMinor: expectedCashBeforeExpensesMinor - cashExpensesMinor,
    expectedInstapayMinor: instapaySalesMinor - instapayExpensesMinor,
  };
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------ shared building blocks

  private saleWhere(range: Range | null, filters: SaleFilters): Prisma.Sql {
    const parts: Prisma.Sql[] = range
      ? [Prisma.sql`s."occurredAt" >= ${utc(range.from)} AND s."occurredAt" < ${utc(range.to)}`]
      : [Prisma.sql`TRUE`];
    if (filters.shiftId) parts.push(Prisma.sql`s."shiftId" = ${filters.shiftId}::uuid`);
    if (filters.cashierId) parts.push(Prisma.sql`s."userId" = ${filters.cashierId}::uuid`);
    if (filters.paymentMethod === 'UNSPECIFIED') parts.push(Prisma.sql`s."paymentMethod" IS NULL`);
    else if (filters.paymentMethod) parts.push(Prisma.sql`s."paymentMethod" = ${filters.paymentMethod}::"PaymentMethod"`);
    if (filters.productId) parts.push(Prisma.sql`sl."productId" = ${filters.productId}::uuid`);
    if (filters.categoryId === 'none') parts.push(Prisma.sql`p."categoryId" IS NULL`);
    else if (filters.categoryId) parts.push(Prisma.sql`p."categoryId" = ${filters.categoryId}::uuid`);
    return Prisma.join(parts, ' AND ');
  }

  private expenseWhere(range: Range | null, shiftId?: string): Prisma.Sql {
    const parts: Prisma.Sql[] = [Prisma.sql`e."deletedAt" IS NULL`];
    if (range) parts.push(Prisma.sql`e."occurredAt" >= ${utc(range.from)} AND e."occurredAt" < ${utc(range.to)}`);
    if (shiftId) parts.push(Prisma.sql`e."shiftId" = ${shiftId}::uuid`);
    return Prisma.join(parts, ' AND ');
  }

  /** Stock bought with a price: supplier purchases and priced manual stock-in. */
  private async stockPurchases(range: Range) {
    const [row] = await this.prisma.$queryRaw<Array<{ value: Prisma.Decimal; count: number }>>(Prisma.sql`
      SELECT COALESCE(SUM(m."quantityDelta" * m."unitCostMinor"), 0)::numeric AS "value",
             COUNT(DISTINCT COALESCE(m."sourceId"::text, m."id"::text))::int AS "count"
      FROM "StockMovement" m
      WHERE m."source" IN ('PURCHASE', 'STOCK_IN') AND m."unitCostMinor" IS NOT NULL
        AND m."occurredAt" >= ${utc(range.from)} AND m."occurredAt" < ${utc(range.to)}`);
    return { purchasesMinor: minor(row?.value), purchasesCount: row?.count ?? 0 };
  }

  /** The central computation: the same numbers for Overview, Reports and shift summaries. */
  async financeFor(range: Range | null, filters: SaleFilters = {}): Promise<FinanceSummary> {
    const [[sales], [expenses], purchases] = await Promise.all([
      this.prisma.$queryRaw<LineRow[]>(Prisma.sql`SELECT ${LINE_SUMS} ${LINES_FROM} WHERE ${this.saleWhere(range, filters)}`),
      this.prisma.$queryRaw<Array<{ total: bigint; count: number }>>(Prisma.sql`
        SELECT COALESCE(SUM(e."amountMinor"), 0)::bigint AS "total", COUNT(*)::int AS "count"
        FROM "Expense" e WHERE ${this.expenseWhere(range, filters.shiftId)}`),
      range ? this.stockPurchases(range) : Promise.resolve({ purchasesMinor: 0, purchasesCount: 0 }),
    ]);
    const metrics = lineMetrics(sales);
    return summarizeFinance({
      salesCount: metrics.orders,
      revenueMinor: metrics.revenueMinor,
      costedRevenueMinor: metrics.costedRevenueMinor,
      cogsMinor: metrics.cogsMinor,
      expensesMinor: minor(expenses?.total),
      expensesCount: expenses?.count ?? 0,
      ...purchases,
    });
  }

  // ------------------------------------------------------------------ analytics report

  async getAnalytics(rawQuery: unknown) {
    const query = analyticsQuerySchema.parse(rawQuery);
    const range = { from: new Date(query.from), to: new Date(query.to) };
    const filters: SaleFilters = {
      productId: query.productId,
      categoryId: query.categoryId,
      shiftId: query.shiftId,
      cashierId: query.cashierId,
      paymentMethod: query.paymentMethod,
    };
    const where = this.saleWhere(range, filters);
    const expenseWhere = this.expenseWhere(range, filters.shiftId);

    const [
      summary,
      byDay,
      byHour,
      byWeekday,
      byPayment,
      products,
      categories,
      byShift,
      expensesByCategory,
      expensesByDay,
      consumption,
      unsoldProducts,
    ] = await Promise.all([
      this.financeFor(range, filters),
      this.prisma.$queryRaw<Array<LineRow & { date: string }>>(Prisma.sql`
        SELECT ${BUSINESS_DATE} AS "date", ${LINE_SUMS} ${LINES_FROM} WHERE ${where} GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<Array<LineRow & { hour: number }>>(Prisma.sql`
        SELECT EXTRACT(HOUR FROM ${LOCAL})::int AS "hour", ${LINE_SUMS} ${LINES_FROM} WHERE ${where} GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<Array<LineRow & { weekday: number; days: number }>>(Prisma.sql`
        SELECT EXTRACT(DOW FROM (${LOCAL} - INTERVAL '8 hours'))::int AS "weekday",
               COUNT(DISTINCT ${BUSINESS_DATE})::int AS "days", ${LINE_SUMS}
        ${LINES_FROM} WHERE ${where} GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<Array<LineRow & { method: string | null }>>(Prisma.sql`
        SELECT s."paymentMethod"::text AS "method", ${LINE_SUMS} ${LINES_FROM} WHERE ${where} GROUP BY 1 ORDER BY 3 DESC`),
      this.prisma.$queryRaw<Array<LineRow & { productId: string; name: string; categoryName: string | null }>>(Prisma.sql`
        SELECT sl."productId" AS "productId", COALESCE(MAX(p."name"), MAX(sl."productNameSnapshot")) AS "name",
               MAX(c."name") AS "categoryName", ${LINE_SUMS}
        ${LINES_FROM} LEFT JOIN "Category" c ON c."id" = p."categoryId"
        WHERE ${where} GROUP BY sl."productId" ORDER BY "revenue" DESC`),
      this.prisma.$queryRaw<Array<LineRow & { categoryId: string | null; name: string | null; products: number }>>(Prisma.sql`
        SELECT p."categoryId" AS "categoryId", MAX(c."name") AS "name", COUNT(DISTINCT sl."productId")::int AS "products",
               ${LINE_SUMS}
        ${LINES_FROM} LEFT JOIN "Category" c ON c."id" = p."categoryId"
        WHERE ${where} GROUP BY p."categoryId" ORDER BY "revenue" DESC`),
      this.prisma.$queryRaw<Array<LineRow & {
        shiftId: string; shiftNumber: number; shiftName: string; openedAt: Date; closedAt: Date | null;
        username: string; displayName: string;
      }>>(Prisma.sql`
        SELECT s."shiftId" AS "shiftId", MAX(sh."shiftNumber") AS "shiftNumber", MAX(sh."shiftName") AS "shiftName",
               MAX(sh."openedAt") AS "openedAt", MAX(sh."closedAt") AS "closedAt",
               MAX(u."username") AS "username", MAX(u."displayName") AS "displayName", ${LINE_SUMS}
        ${LINES_FROM} JOIN "Shift" sh ON sh."id" = s."shiftId" JOIN "User" u ON u."id" = sh."openedBy"
        WHERE ${where} GROUP BY s."shiftId" ORDER BY MAX(sh."openedAt") DESC`),
      this.prisma.$queryRaw<Array<{ categoryId: string | null; name: string | null; total: bigint; count: number }>>(Prisma.sql`
        SELECT e."categoryId" AS "categoryId", MAX(ec."name") AS "name",
               COALESCE(SUM(e."amountMinor"), 0)::bigint AS "total", COUNT(*)::int AS "count"
        FROM "Expense" e LEFT JOIN "ExpenseCategory" ec ON ec."id" = e."categoryId"
        WHERE ${expenseWhere} GROUP BY e."categoryId" ORDER BY 3 DESC`),
      this.prisma.$queryRaw<Array<{ date: string; total: bigint; count: number }>>(Prisma.sql`
        SELECT TO_CHAR((e."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Cairo') - INTERVAL '8 hours', 'YYYY-MM-DD') AS "date",
               COALESCE(SUM(e."amountMinor"), 0)::bigint AS "total", COUNT(*)::int AS "count"
        FROM "Expense" e WHERE ${expenseWhere} GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<Array<{ itemId: string; name: string; unit: string; quantity: Prisma.Decimal; value: Prisma.Decimal | null; costMissing: boolean }>>(Prisma.sql`
        SELECT i."id" AS "itemId", i."name" AS "name", i."unit" AS "unit",
               COALESCE(SUM(-m."quantityDelta"), 0)::numeric AS "quantity",
               SUM(-m."quantityDelta" * m."unitCostMinor")::numeric AS "value",
               BOOL_OR(m."unitCostMinor" IS NULL) AS "costMissing"
        FROM "StockMovement" m JOIN "InventoryItem" i ON i."id" = m."inventoryItemId"
        WHERE m."source" = 'SALE' AND m."occurredAt" >= ${utc(range.from)} AND m."occurredAt" < ${utc(range.to)}
        GROUP BY i."id" ORDER BY 4 DESC LIMIT 25`),
      this.prisma.$queryRaw<Array<{ id: string; name: string; categoryName: string | null }>>(Prisma.sql`
        SELECT p."id", p."name", c."name" AS "categoryName"
        FROM "Product" p LEFT JOIN "Category" c ON c."id" = p."categoryId"
        WHERE p."active" = true AND p."basePriceMinor" IS NOT NULL
          ${filters.categoryId === 'none' ? Prisma.sql`AND p."categoryId" IS NULL` : filters.categoryId ? Prisma.sql`AND p."categoryId" = ${filters.categoryId}::uuid` : Prisma.empty}
          AND NOT EXISTS (
            SELECT 1 FROM "SaleLine" sl JOIN "Sale" s ON s."id" = sl."saleId"
            WHERE sl."productId" = p."id" AND s."occurredAt" >= ${utc(range.from)} AND s."occurredAt" < ${utc(range.to)})
        ORDER BY p."name" LIMIT 500`),
    ]);

    // Expenses per shift (a shift's own expenses, not filtered by product/category).
    const shiftIds = byShift.map((row) => row.shiftId);
    const shiftExpenses = shiftIds.length
      ? await this.prisma.expense.groupBy({
          by: ['shiftId'],
          where: { shiftId: { in: shiftIds }, deletedAt: null },
          _sum: { amountMinor: true },
          _count: { _all: true },
        })
      : [];
    const expensesByShift = new Map(shiftExpenses.map((row) => [row.shiftId, row]));

    const shifts = byShift.map((row) => {
      const metrics = withProfit(lineMetrics(row));
      const expensesMinor = expensesByShift.get(row.shiftId)?._sum.amountMinor ?? 0;
      return {
        shiftId: row.shiftId,
        shiftNumber: row.shiftNumber,
        shiftName: row.shiftName,
        cashier: row.displayName,
        type: shiftTypeOf({ username: row.username, shiftName: row.shiftName, openedAt: row.openedAt }),
        openedAt: row.openedAt,
        closedAt: row.closedAt,
        ...metrics,
        averageOrderMinor: metrics.orders ? Math.round(metrics.revenueMinor / metrics.orders) : 0,
        expensesMinor,
        netOperatingMinor: (metrics.grossProfitMinor ?? 0) - expensesMinor,
      };
    });
    const shiftTypes = (['MORNING', 'NIGHT'] as ShiftType[]).map((type) => {
      const rows = shifts.filter((shift) => shift.type === type);
      const revenueMinor = rows.reduce((sum, row) => sum + row.revenueMinor, 0);
      const orders = rows.reduce((sum, row) => sum + row.orders, 0);
      const costedRevenueMinor = rows.reduce((sum, row) => sum + row.costedRevenueMinor, 0);
      const cogsMinor = rows.reduce((sum, row) => sum + row.cogsMinor, 0);
      const expensesMinor = rows.reduce((sum, row) => sum + row.expensesMinor, 0);
      return {
        type,
        shifts: rows.length,
        orders,
        averageOrderMinor: orders ? Math.round(revenueMinor / orders) : 0,
        averageOrdersPerShift: rows.length ? Math.round((orders / rows.length) * 10) / 10 : 0,
        averageRevenuePerShiftMinor: rows.length ? Math.round(revenueMinor / rows.length) : 0,
        ...withProfit({ revenueMinor, costedRevenueMinor, cogsMinor }),
        expensesMinor,
      };
    });

    const productRows = products.map((row) => ({
      productId: row.productId,
      name: row.name,
      categoryName: row.categoryName,
      ...withProfit(lineMetrics(row)),
    }));
    const categoryRows = categories.map((row) => ({
      categoryId: row.categoryId,
      name: row.name ?? 'Uncategorized',
      products: row.products,
      ...withProfit(lineMetrics(row)),
    }));
    const hourRows = byHour.map((row) => ({ hour: row.hour, ...lineMetrics(row) }));
    const weekdayRows = byWeekday.map((row) => ({
      weekday: row.weekday,
      name: WEEKDAYS[row.weekday] ?? String(row.weekday),
      days: row.days,
      ...lineMetrics(row),
    }));
    const dayExpenseMap = new Map(expensesByDay.map((row) => [row.date, minor(row.total)]));
    const dayRows = byDay.map((row) => {
      const metrics = lineMetrics(row);
      return {
        date: row.date,
        ...metrics,
        averageOrderMinor: metrics.orders ? Math.round(metrics.revenueMinor / metrics.orders) : 0,
        grossProfitMinor: metrics.revenueMinor - metrics.cogsMinor,
        expensesMinor: dayExpenseMap.get(row.date) ?? 0,
      };
    });
    for (const [date, expensesMinor] of dayExpenseMap) {
      if (!dayRows.some((row) => row.date === date)) {
        dayRows.push({ date, orders: 0, revenueMinor: 0, costedRevenueMinor: 0, cogsMinor: 0, quantity: 0, averageOrderMinor: 0, grossProfitMinor: 0, expensesMinor });
      }
    }
    dayRows.sort((a, b) => a.date.localeCompare(b.date));

    let comparison: null | {
      from: string; to: string; summary: FinanceSummary;
      change: Record<string, { absolute: number; percent: number | null }>;
    } = null;
    if (query.compareFrom && query.compareTo) {
      const previous = await this.financeFor({ from: new Date(query.compareFrom), to: new Date(query.compareTo) }, filters);
      const keys = ['revenueMinor', 'salesCount', 'averageOrderMinor', 'grossProfitMinor', 'expensesMinor', 'netOperatingMinor', 'purchasesMinor'] as const;
      comparison = {
        from: query.compareFrom,
        to: query.compareTo,
        summary: previous,
        change: Object.fromEntries(keys.map((key) => [key, {
          absolute: summary[key] - previous[key],
          percent: percentChange(summary[key], previous[key]),
        }])),
      };
    }

    const leastProfitable = productRows
      .filter((row) => row.grossProfitMinor !== null)
      .sort((a, b) => (a.grossMarginPercent ?? 0) - (b.grossMarginPercent ?? 0));
    const missingCostProducts = productRows
      .filter((row) => row.uncostedRevenueMinor > 0)
      .map((row) => ({ productId: row.productId, name: row.name, uncostedRevenueMinor: row.uncostedRevenueMinor }));

    const result = {
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      generatedAt: new Date().toISOString(),
      filtersApplied: filters,
      expensesFilterNote: 'Expenses are filtered by date and shift only; product, category, cashier and payment filters apply to sales.',
      summary,
      comparison,
      byDay: dayRows,
      byHour: hourRows,
      byWeekday: weekdayRows,
      byPayment: byPayment.map((row) => ({ method: row.method ?? 'UNSPECIFIED', ...lineMetrics(row) })),
      products: productRows,
      categories: categoryRows,
      shifts,
      shiftTypes,
      expensesByCategory: expensesByCategory.map((row) => ({
        categoryId: row.categoryId,
        name: row.name ?? 'Uncategorized',
        amountMinor: minor(row.total),
        count: row.count,
        sharePercent: percentOf(minor(row.total), summary.expensesMinor),
      })),
      expensesByDay: expensesByDay.map((row) => ({ date: row.date, amountMinor: minor(row.total), count: row.count })),
      inventoryConsumption: consumption.map((row) => ({
        itemId: row.itemId,
        name: row.name,
        unit: row.unit,
        quantity: Number(row.quantity),
        valueMinor: row.costMissing || row.value === null ? null : minor(row.value),
      })),
      rankings: {
        bestSellers: [...productRows].sort((a, b) => b.quantity - a.quantity).slice(0, 10),
        slowSellers: [...productRows].sort((a, b) => a.quantity - b.quantity).slice(0, 10),
        unsoldProducts: unsoldProducts.slice(0, 50),
        unsoldProductCount: unsoldProducts.length,
        mostProfitable: [...productRows]
          .filter((row) => row.grossProfitMinor !== null)
          .sort((a, b) => (b.grossProfitMinor ?? 0) - (a.grossProfitMinor ?? 0))
          .slice(0, 10),
        leastProfitable: leastProfitable.slice(0, 10),
        lowMargin: leastProfitable.filter((row) => (row.grossMarginPercent ?? 100) < 30).slice(0, 10),
        missingCostProducts,
      },
      highlights: {
        bestProduct: productRows[0] ?? null,
        bestCategory: categoryRows[0] ?? null,
        peakHour: [...hourRows].sort((a, b) => b.orders - a.orders || b.revenueMinor - a.revenueMinor)[0] ?? null,
        busiestWeekday: [...weekdayRows].sort((a, b) => b.revenueMinor - a.revenueMinor)[0] ?? null,
      },
    };
    return { ...result, insights: this.insights(result) };
  }

  /** Plain-English observations, each derived only from figures in the report. */
  private insights(report: {
    summary: FinanceSummary;
    comparison: { change: Record<string, { absolute: number; percent: number | null }> } | null;
    products: Array<{ name: string; revenueMinor: number; quantity: number }>;
    byDay: Array<{ date: string }>;
    shiftTypes: Array<{ type: ShiftType; shifts: number; revenueMinor: number; averageRevenuePerShiftMinor: number }>;
    expensesByCategory: Array<{ name: string; amountMinor: number; sharePercent: number | null }>;
    rankings: { lowMargin: Array<{ name: string; grossMarginPercent: number | null }>; missingCostProducts: unknown[]; unsoldProductCount: number };
    highlights: {
      peakHour: { hour: number; orders: number } | null;
      busiestWeekday: { name: string; revenueMinor: number } | null;
    };
  }): Array<{ tone: 'positive' | 'neutral' | 'warning'; text: string }> {
    const out: Array<{ tone: 'positive' | 'neutral' | 'warning'; text: string }> = [];
    const { summary } = report;
    if (summary.salesCount === 0) {
      out.push({ tone: 'neutral', text: 'No sales were recorded in this period.' });
      if (summary.expensesMinor > 0) out.push({ tone: 'warning', text: `${egp(summary.expensesMinor)} of expenses were recorded with no sales in the same period.` });
      return out;
    }
    const revenueChange = report.comparison?.change.revenueMinor;
    if (revenueChange && revenueChange.percent !== null && revenueChange.absolute !== 0) {
      out.push({
        tone: revenueChange.absolute > 0 ? 'positive' : 'warning',
        text: `Sales are ${revenueChange.absolute > 0 ? 'up' : 'down'} ${Math.abs(revenueChange.percent)}% (${egp(Math.abs(revenueChange.absolute))}) compared with the previous period.`,
      });
    }
    const top = report.products[0];
    if (top && summary.revenueMinor > 0) {
      out.push({ tone: 'neutral', text: `${top.name} is the top seller, bringing in ${egp(top.revenueMinor)} (${percentOf(top.revenueMinor, summary.revenueMinor)}% of sales).` });
    }
    const peak = report.highlights.peakHour;
    if (peak && peak.orders > 1) {
      out.push({ tone: 'neutral', text: `The busiest hour is ${hourLabel(peak.hour)} with ${peak.orders} orders.` });
    }
    if (report.byDay.length >= 7 && report.highlights.busiestWeekday) {
      out.push({ tone: 'neutral', text: `${report.highlights.busiestWeekday.name} is the strongest weekday by sales.` });
    }
    const [morning, night] = report.shiftTypes;
    if (morning && night && morning.shifts > 0 && night.shifts > 0) {
      const leader = morning.averageRevenuePerShiftMinor >= night.averageRevenuePerShiftMinor ? morning : night;
      const other = leader === morning ? night : morning;
      out.push({ tone: 'neutral', text: `${leader.type === 'MORNING' ? 'Morning' : 'Night'} shifts average ${egp(leader.averageRevenuePerShiftMinor)} per shift, against ${egp(other.averageRevenuePerShiftMinor)} for ${other.type === 'MORNING' ? 'morning' : 'night'} shifts.` });
    }
    if (summary.grossMarginPercent !== null && summary.revenueMinor > 0) {
      out.push({ tone: summary.grossMarginPercent >= 50 ? 'positive' : 'neutral', text: `Gross margin is ${summary.grossMarginPercent}%.` });
    }
    for (const product of report.rankings.lowMargin.slice(0, 3)) {
      out.push({ tone: 'warning', text: `${product.name} has a low margin of ${product.grossMarginPercent}%; review its price or recipe cost.` });
    }
    if (summary.expenseToSalesPercent !== null && summary.expensesMinor > 0) {
      out.push({
        tone: summary.expenseToSalesPercent > 30 ? 'warning' : 'neutral',
        text: `Expenses equal ${summary.expenseToSalesPercent}% of sales (${egp(summary.expensesMinor)}).`,
      });
      const topExpense = report.expensesByCategory[0];
      if (topExpense) out.push({ tone: 'neutral', text: `${topExpense.name} is the largest expense category at ${egp(topExpense.amountMinor)} (${topExpense.sharePercent}% of expenses).` });
    }
    if (summary.netOperatingMinor < 0) {
      out.push({ tone: 'warning', text: `Expenses exceeded gross profit by ${egp(-summary.netOperatingMinor)} in this period.` });
    }
    if (report.rankings.unsoldProductCount > 0) {
      out.push({ tone: 'neutral', text: `${report.rankings.unsoldProductCount} active product(s) had no sales in this period.` });
    }
    return out;
  }

  // ------------------------------------------------------------------ shift financial summary

  async getCurrentShiftSummary(user: AuthenticatedUser) {
    const shift = await this.prisma.shift.findFirst({ where: { closedAt: null }, orderBy: { openedAt: 'desc' }, select: { id: true } });
    if (!shift) return null;
    return this.getShiftSummary(user, shift.id);
  }

  async getShiftSummary(user: AuthenticatedUser, shiftId: string) {
    const shift = await this.prisma.shift.findUnique({
      where: { id: shiftId },
      include: {
        openUser: { select: { id: true, username: true, displayName: true } },
        closeUser: { select: { id: true, username: true, displayName: true } },
      },
    });
    if (!shift) throw new NotFoundException('Shift was not found');
    const isAdmin = user.role === 'ADMIN';
    if (!isAdmin && shift.openedBy !== user.id) throw new ForbiddenException('You can only view your own shifts');

    const window = { from: shift.openedAt, to: shift.closedAt ?? new Date() };
    // All of the shift's sales and expenses, plus stock purchases received during the shift window.
    const [finance, sales, expenses, purchases, payments, topProducts] = await Promise.all([
      this.financeFor(null, { shiftId }).then(async (summary) => {
        const purchasesInWindow = await this.stockPurchases({ from: window.from, to: new Date(window.to.getTime() + 1) });
        return summarizeFinance({ ...summary, ...purchasesInWindow });
      }),
      this.prisma.sale.findMany({
        where: { shiftId },
        orderBy: { occurredAt: 'asc' },
        include: { lines: true, user: { select: { displayName: true } } },
      }),
      this.prisma.expense.findMany({
        where: { shiftId, deletedAt: null },
        orderBy: { occurredAt: 'asc' },
        include: { category: { select: { name: true } }, user: { select: { displayName: true } } },
      }),
      isAdmin
        ? this.prisma.stockMovement.findMany({
            where: { source: { in: ['PURCHASE', 'STOCK_IN'] }, occurredAt: { gte: window.from, lte: window.to } },
            orderBy: { occurredAt: 'asc' },
            include: { inventoryItem: { select: { name: true, unit: true } } },
          })
        : Promise.resolve([]),
      this.prisma.sale.groupBy({ by: ['paymentMethod'], where: { shiftId }, _sum: { totalMinor: true }, _count: { _all: true } }),
      this.prisma.saleLine.groupBy({
        by: ['productId', 'productNameSnapshot'],
        where: { sale: { shiftId } },
        _sum: { quantity: true, lineTotalMinor: true },
        orderBy: { _sum: { lineTotalMinor: 'desc' } },
        take: 8,
      }),
    ]);

    type Activity = {
      id: string; kind: 'SHIFT_OPENED' | 'SALE' | 'EXPENSE' | 'STOCK_PURCHASE' | 'SHIFT_CLOSED';
      direction: 'IN' | 'OUT' | 'STOCK' | 'EVENT'; occurredAt: Date; title: string; detail?: string;
      amountMinor?: number; paymentMethod?: string | null; reference?: string;
    };
    const activity: Activity[] = [
      { id: `open-${shift.id}`, kind: 'SHIFT_OPENED', direction: 'EVENT', occurredAt: shift.openedAt, title: 'Shift opened', detail: shift.openUser.displayName, amountMinor: shift.openingCashMinor } satisfies Activity,
      ...sales.map((sale): Activity => ({
        id: sale.id,
        kind: 'SALE',
        direction: 'IN',
        occurredAt: sale.occurredAt,
        title: `Receipt #${sale.receiptNumber}`,
        detail: sale.lines.map((line) => `${Number(line.quantity)}× ${line.productNameSnapshot}${line.optionNameSnapshot ? ` (${line.optionNameSnapshot})` : ''}`).join(', '),
        amountMinor: sale.totalMinor,
        paymentMethod: sale.paymentMethod,
        reference: String(sale.receiptNumber),
      })),
      ...expenses.map((expense): Activity => ({
        id: expense.id,
        kind: 'EXPENSE',
        direction: 'OUT',
        occurredAt: expense.occurredAt,
        title: expense.description,
        detail: [expense.category?.name, expense.user.displayName].filter(Boolean).join(' · '),
        amountMinor: expense.amountMinor,
        paymentMethod: expense.paymentMethod,
      })),
      ...purchases.map((movement): Activity => ({
        id: movement.id,
        kind: 'STOCK_PURCHASE',
        direction: 'STOCK',
        occurredAt: movement.occurredAt,
        title: `${movement.source === 'PURCHASE' ? 'Purchase' : 'Stock in'}: ${movement.inventoryItem.name}`,
        detail: `${Number(movement.quantityDelta)} ${movement.inventoryItem.unit}${movement.reason ? ` · ${movement.reason}` : ''}`,
        amountMinor: movement.unitCostMinor ? minor(movement.quantityDelta.mul(movement.unitCostMinor)) : undefined,
      })),
      ...(shift.closedAt ? [{ id: `close-${shift.id}`, kind: 'SHIFT_CLOSED', direction: 'EVENT', occurredAt: shift.closedAt, title: 'Shift closed', detail: shift.closeUser?.displayName } as Activity] : []),
    ].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

    const type = shiftTypeOf({ username: shift.openUser.username, shiftName: shift.shiftName, openedAt: shift.openedAt });
    const cash = drawerReconciliation(shift.openingCashMinor, payments, expenses);
    const openBills = shift.closedAt ? 0 : await this.prisma.heldOrder.count({ where: { status: 'OPEN' } });
    const base = {
      id: shift.id,
      shiftNumber: shift.shiftNumber,
      shiftName: shift.shiftName,
      type,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      openingCashMinor: shift.openingCashMinor,
      cashier: shift.openUser,
      closedBy: shift.closeUser,
      payments: payments.map((row) => ({ method: row.paymentMethod ?? 'UNSPECIFIED', orders: row._count._all, revenueMinor: row._sum.totalMinor ?? 0 })),
      cash,
      openBills,
      expenses: expenses.map((expense) => ({
        id: expense.id,
        occurredAt: expense.occurredAt,
        description: expense.description,
        category: expense.category?.name ?? null,
        paymentMethod: expense.paymentMethod,
        amountMinor: expense.amountMinor,
        recordedBy: expense.user.displayName,
      })),
      topProducts: topProducts.map((row) => ({ productId: row.productId, name: row.productNameSnapshot, quantity: Number(row._sum.quantity ?? 0), revenueMinor: row._sum.lineTotalMinor ?? 0 })),
      receipts: sales.map((sale) => ({
        id: sale.id,
        receiptNumber: sale.receiptNumber,
        occurredAt: sale.occurredAt,
        paymentMethod: sale.paymentMethod,
        orderType: sale.orderType,
        customerName: sale.customerName,
        tableNumber: sale.tableNumber,
        totalMinor: sale.totalMinor,
        cashier: sale.user.displayName,
        lines: sale.lines.map((line) => ({
          id: line.id,
          productName: line.productNameSnapshot,
          optionName: line.optionNameSnapshot,
          quantity: Number(line.quantity),
          unitPriceMinor: line.unitPriceMinor,
          lineTotalMinor: line.lineTotalMinor,
        })),
      })),
      activity: activity.filter((entry) => isAdmin || entry.direction !== 'STOCK'),
    };
    if (!isAdmin) {
      return {
        ...base,
        finance: {
          salesCount: finance.salesCount,
          revenueMinor: finance.revenueMinor,
          averageOrderMinor: finance.averageOrderMinor,
        },
      };
    }
    return { ...base, finance };
  }

  /** Per-shift figures for the Shift History list. */
  async shiftListFigures(shiftIds: string[]) {
    if (!shiftIds.length) return new Map<string, { finance: FinanceInput; expensesMinor: number; expensesCount: number }>();
    const [lines, expenses] = await Promise.all([
      this.prisma.$queryRaw<Array<LineRow & { shiftId: string }>>(Prisma.sql`
        SELECT s."shiftId" AS "shiftId", ${LINE_SUMS} ${LINES_FROM}
        WHERE s."shiftId" IN (${Prisma.join(shiftIds.map((id) => Prisma.sql`${id}::uuid`))})
        GROUP BY s."shiftId"`),
      this.prisma.expense.groupBy({
        by: ['shiftId'],
        where: { shiftId: { in: shiftIds }, deletedAt: null },
        _sum: { amountMinor: true },
        _count: { _all: true },
      }),
    ]);
    const lineMap = new Map(lines.map((row) => [row.shiftId, lineMetrics(row)]));
    const expenseMap = new Map(expenses.map((row) => [row.shiftId, row]));
    return new Map(shiftIds.map((id) => {
      const metrics = lineMap.get(id) ?? lineMetrics(undefined);
      const expense = expenseMap.get(id);
      const finance: FinanceInput = {
        ...emptyFinanceInput(),
        salesCount: metrics.orders,
        revenueMinor: metrics.revenueMinor,
        costedRevenueMinor: metrics.costedRevenueMinor,
        cogsMinor: metrics.cogsMinor,
        expensesMinor: expense?._sum.amountMinor ?? 0,
        expensesCount: expense?._count._all ?? 0,
      };
      return [id, { finance, expensesMinor: finance.expensesMinor, expensesCount: finance.expensesCount }];
    }));
  }
}
