import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { periodRange, type PeriodPreset } from './format';

/** Mirrors apps/api/src/business/finance.ts — the single set of financial formulas. */
export type FinanceSummary = {
  salesCount: number;
  revenueMinor: number;
  costedRevenueMinor: number;
  uncostedRevenueMinor: number;
  cogsMinor: number;
  grossProfitMinor: number;
  grossMarginPercent: number | null;
  expensesMinor: number;
  expensesCount: number;
  netOperatingMinor: number;
  purchasesMinor: number;
  purchasesCount: number;
  averageOrderMinor: number;
  costComplete: boolean;
  costCoveragePercent: number | null;
  expenseToSalesPercent: number | null;
};

type LineMetrics = { orders: number; revenueMinor: number; costedRevenueMinor: number; cogsMinor: number; quantity: number };
type ProfitMetrics = LineMetrics & {
  uncostedRevenueMinor: number;
  costComplete: boolean;
  grossProfitMinor: number | null;
  grossMarginPercent: number | null;
};

export type ProductRow = ProfitMetrics & { productId: string; name: string; categoryName: string | null };
export type ShiftType = 'MORNING' | 'NIGHT';

export type AnalyticsReport = {
  range: { from: string; to: string };
  generatedAt: string;
  expensesFilterNote: string;
  summary: FinanceSummary;
  comparison: null | {
    from: string;
    to: string;
    summary: FinanceSummary;
    change: Record<'revenueMinor' | 'salesCount' | 'averageOrderMinor' | 'grossProfitMinor' | 'expensesMinor' | 'netOperatingMinor' | 'purchasesMinor', { absolute: number; percent: number | null }>;
  };
  byDay: Array<LineMetrics & { date: string; averageOrderMinor: number; grossProfitMinor: number; expensesMinor: number }>;
  byHour: Array<LineMetrics & { hour: number }>;
  byWeekday: Array<LineMetrics & { weekday: number; name: string; days: number }>;
  byPayment: Array<LineMetrics & { method: 'CASH' | 'INSTAPAY' | 'UNSPECIFIED' }>;
  products: ProductRow[];
  categories: Array<ProfitMetrics & { categoryId: string | null; name: string; products: number }>;
  shifts: Array<ProfitMetrics & {
    shiftId: string; shiftNumber: number; shiftName: string; cashier: string; type: ShiftType;
    openedAt: string; closedAt: string | null; averageOrderMinor: number; expensesMinor: number; netOperatingMinor: number;
  }>;
  shiftTypes: Array<{
    type: ShiftType; shifts: number; orders: number; revenueMinor: number; averageOrderMinor: number;
    averageOrdersPerShift: number; averageRevenuePerShiftMinor: number; grossProfitMinor: number | null;
    grossMarginPercent: number | null; costComplete: boolean; expensesMinor: number;
  }>;
  expensesByCategory: Array<{ categoryId: string | null; name: string; amountMinor: number; count: number; sharePercent: number | null }>;
  expensesByDay: Array<{ date: string; amountMinor: number; count: number }>;
  inventoryConsumption: Array<{ itemId: string; name: string; unit: string; quantity: number; valueMinor: number | null }>;
  rankings: {
    bestSellers: ProductRow[];
    slowSellers: ProductRow[];
    unsoldProducts: Array<{ id: string; name: string; categoryName: string | null }>;
    unsoldProductCount: number;
    mostProfitable: ProductRow[];
    leastProfitable: ProductRow[];
    lowMargin: ProductRow[];
    missingCostProducts: Array<{ productId: string; name: string; uncostedRevenueMinor: number }>;
  };
  highlights: {
    bestProduct: ProductRow | null;
    bestCategory: (ProfitMetrics & { name: string }) | null;
    peakHour: (LineMetrics & { hour: number }) | null;
    busiestWeekday: (LineMetrics & { name: string }) | null;
  };
  insights: Array<{ tone: 'positive' | 'neutral' | 'warning'; text: string }>;
};

export type AnalyticsFilters = {
  productId?: string;
  categoryId?: string;
  shiftId?: string;
  cashierId?: string;
  paymentMethod?: string;
};

export type PeriodSelection = { preset: PeriodPreset; customFrom: string; customTo: string };

export function rangeFor(selection: PeriodSelection) {
  return periodRange(selection.preset, { from: selection.customFrom, to: selection.customTo });
}

export function analyticsParams(selection: PeriodSelection, filters: AnalyticsFilters = {}, compare = true): URLSearchParams {
  const range = rangeFor(selection);
  const params = new URLSearchParams({ from: range.from, to: range.to });
  if (compare) {
    params.set('compareFrom', range.compareFrom);
    params.set('compareTo', range.compareTo);
  }
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  return params;
}

export function useAnalytics(selection: PeriodSelection, filters: AnalyticsFilters = {}) {
  const params = analyticsParams(selection, filters);
  return useQuery({
    queryKey: ['analytics', params.toString()],
    queryFn: () => api<AnalyticsReport>(`/reports/analytics?${params}`),
    placeholderData: (previous) => previous,
  });
}

export type ShiftSummary = {
  id: string;
  shiftNumber: number;
  shiftName: string;
  type: ShiftType;
  openedAt: string;
  closedAt: string | null;
  openingCashMinor: number;
  cashier: { id: string; username: string; displayName: string };
  closedBy: { id: string; username: string; displayName: string } | null;
  finance: Partial<FinanceSummary> & { salesCount: number; revenueMinor: number; averageOrderMinor: number };
  payments: Array<{ method: string; orders: number; revenueMinor: number }>;
  /** Expected cash in the drawer and expected InstaPay. */
  cash?: import('./records').CashReconciliation;
  openBills?: number;
  expenses?: Array<{
    id: string; occurredAt: string; description: string; category: string | null;
    paymentMethod: 'CASH' | 'INSTAPAY' | null; amountMinor: number; recordedBy: string;
  }>;
  topProducts: Array<{ productId: string; name: string; quantity: number; revenueMinor: number }>;
  receipts: Array<{
    id: string; receiptNumber: number; occurredAt: string; paymentMethod: string | null; orderType: string;
    customerName: string | null; tableNumber?: number | null; totalMinor: number; cashier: string;
    lines: Array<{ id: string; productName: string; optionName: string | null; quantity: number; unitPriceMinor: number; lineTotalMinor: number }>;
  }>;
  activity: Array<{
    id: string; kind: 'SHIFT_OPENED' | 'SALE' | 'EXPENSE' | 'STOCK_PURCHASE' | 'SHIFT_CLOSED';
    direction: 'IN' | 'OUT' | 'STOCK' | 'EVENT'; occurredAt: string; title: string; detail?: string;
    amountMinor?: number; paymentMethod?: string | null; reference?: string;
  }>;
};

/** "+12.5%" / "−3%" / "new" for a comparison against a zero baseline. */
export function changeLabel(change: { absolute: number; percent: number | null } | undefined, money: (value: number) => string, isMoney = true) {
  if (!change) return null;
  const direction: 'up' | 'down' | 'flat' = change.absolute > 0 ? 'up' : change.absolute < 0 ? 'down' : 'flat';
  const absolute = isMoney ? money(Math.abs(change.absolute)) : String(Math.abs(change.absolute));
  const text = change.percent === null
    ? `${direction === 'down' ? '−' : '+'}${absolute}`
    : `${change.percent > 0 ? '+' : ''}${change.percent}% (${direction === 'down' ? '−' : '+'}${absolute})`;
  return { direction, text };
}

/** Rolls daily rows up to ISO-style weeks (starting Saturday) or calendar months. */
export function aggregateDays(
  days: AnalyticsReport['byDay'],
  granularity: 'day' | 'week' | 'month',
): Array<{ key: string; revenueMinor: number; orders: number; grossProfitMinor: number; expensesMinor: number; averageOrderMinor: number }> {
  const buckets = new Map<string, { revenueMinor: number; orders: number; grossProfitMinor: number; expensesMinor: number }>();
  for (const day of days) {
    let key = day.date;
    if (granularity === 'month') key = day.date.slice(0, 7);
    if (granularity === 'week') {
      const [year, month, date] = day.date.split('-').map(Number);
      const utc = new Date(Date.UTC(year!, month! - 1, date!));
      const sinceSaturday = (utc.getUTCDay() + 1) % 7;
      key = new Date(utc.getTime() - sinceSaturday * 86_400_000).toISOString().slice(0, 10);
    }
    const bucket = buckets.get(key) ?? { revenueMinor: 0, orders: 0, grossProfitMinor: 0, expensesMinor: 0 };
    bucket.revenueMinor += day.revenueMinor;
    bucket.orders += day.orders;
    bucket.grossProfitMinor += day.grossProfitMinor;
    bucket.expensesMinor += day.expensesMinor;
    buckets.set(key, bucket);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, bucket]) => ({ key, ...bucket, averageOrderMinor: bucket.orders ? Math.round(bucket.revenueMinor / bucket.orders) : 0 }));
}

/** Same rule as the server (finance.ts): account/shift name first, then the Cairo opening hour. */
export function shiftTypeOf(shift: { username?: string | null; shiftName?: string | null; openedAt: string }): ShiftType {
  const label = `${shift.username ?? ''} ${shift.shiftName ?? ''}`.toLowerCase();
  if (/morning|صباح/.test(label)) return 'MORNING';
  if (/night|evening|مسائ|ليل/.test(label)) return 'NIGHT';
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Cairo' }).format(new Date(shift.openedAt)));
  return hour >= 5 && hour < 16 ? 'MORNING' : 'NIGHT';
}
