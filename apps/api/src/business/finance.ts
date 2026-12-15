/**
 * CHRISTO CAFE V2 — the single definition of every financial figure.
 *
 * Revenue            = sum of sale line totals (what customers paid).
 * Costed revenue     = revenue of sale lines that carry a recorded cost (lineCostMinor > 0, taken from
 *                      the product's recipe or direct stock item at the time of sale).
 * Uncosted revenue   = revenue − costed revenue (product had no recipe/stock link, or its stock had no
 *                      purchase price yet). Informational only.
 * Cost of goods sold = recorded cost of the costed lines (a line without a recorded cost costs 0).
 * Gross profit       = revenue − cost of goods sold. Every sale counts at the price it was sold for,
 *                      whether or not the product has a cost (owner's rule, V3).
 * Gross margin       = gross profit ÷ revenue.
 * Operating expenses = recorded expenses (not deleted) in the period / linked to the shift.
 * Net operating      = gross profit − operating expenses.
 * Stock purchases    = supplier purchases + manual stock-in with a price. Shown separately and NEVER
 *                      subtracted from profit: stock cost reaches profit through cost of goods sold
 *                      when it is sold, so subtracting purchases too would count it twice.
 */

export type FinanceInput = {
  salesCount: number;
  revenueMinor: number;
  costedRevenueMinor: number;
  cogsMinor: number;
  expensesMinor: number;
  expensesCount: number;
  purchasesMinor: number;
  purchasesCount: number;
};

export type FinanceSummary = FinanceInput & {
  averageOrderMinor: number;
  uncostedRevenueMinor: number;
  costComplete: boolean;
  costCoveragePercent: number | null;
  grossProfitMinor: number;
  grossMarginPercent: number | null;
  netOperatingMinor: number;
  expenseToSalesPercent: number | null;
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function percentOf(part: number, whole: number): number | null {
  return whole > 0 ? round1((part / whole) * 100) : null;
}

export function summarizeFinance(input: FinanceInput): FinanceSummary {
  const uncostedRevenueMinor = Math.max(0, input.revenueMinor - input.costedRevenueMinor);
  const grossProfitMinor = input.revenueMinor - input.cogsMinor;
  return {
    ...input,
    averageOrderMinor: input.salesCount > 0 ? Math.round(input.revenueMinor / input.salesCount) : 0,
    uncostedRevenueMinor,
    costComplete: uncostedRevenueMinor === 0,
    costCoveragePercent: percentOf(input.costedRevenueMinor, input.revenueMinor),
    grossProfitMinor,
    grossMarginPercent: percentOf(grossProfitMinor, input.revenueMinor),
    netOperatingMinor: grossProfitMinor - input.expensesMinor,
    expenseToSalesPercent: percentOf(input.expensesMinor, input.revenueMinor),
  };
}

export const emptyFinanceInput = (): FinanceInput => ({
  salesCount: 0,
  revenueMinor: 0,
  costedRevenueMinor: 0,
  cogsMinor: 0,
  expensesMinor: 0,
  expensesCount: 0,
  purchasesMinor: 0,
  purchasesCount: 0,
});

/**
 * Percentage change from `previous` to `current`. Returns null when there is no meaningful
 * percentage (previous is zero), so the UI shows the absolute difference instead of "∞ %".
 */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return round1(((current - previous) / Math.abs(previous)) * 100);
}

export type ShiftType = 'MORNING' | 'NIGHT';

/**
 * Morning or night: from the cashier account ("morning"/"night") or shift name when they say so,
 * otherwise from the Cairo opening hour (05:00–15:59 morning, else night).
 */
export function shiftTypeOf(shift: { username?: string | null; shiftName?: string | null; openedAt: Date }): ShiftType {
  const label = `${shift.username ?? ''} ${shift.shiftName ?? ''}`.toLowerCase();
  if (/morning|صباح/.test(label)) return 'MORNING';
  if (/night|evening|مسائ|ليل/.test(label)) return 'NIGHT';
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Cairo' }).format(shift.openedAt));
  return hour >= 5 && hour < 16 ? 'MORNING' : 'NIGHT';
}

/** Converts a Prisma Decimal / bigint / string / number aggregate to integer minor units. */
export function minor(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const numeric = typeof value === 'number' ? value : Number(String(value));
  return Number.isFinite(numeric) ? Math.round(numeric) : 0;
}
