import { percentChange, shiftTypeOf, summarizeFinance, emptyFinanceInput } from './finance';

describe('central finance formulas', () => {
  it('counts every sale in gross profit (uncosted lines cost 0) and nets operating expenses', () => {
    const summary = summarizeFinance({
      ...emptyFinanceInput(),
      salesCount: 4,
      revenueMinor: 10_000,
      costedRevenueMinor: 6_000,
      cogsMinor: 2_500,
      expensesMinor: 1_000,
      expensesCount: 2,
      purchasesMinor: 9_999,
      purchasesCount: 1,
    });
    expect(summary.averageOrderMinor).toBe(2_500);
    expect(summary.uncostedRevenueMinor).toBe(4_000);
    expect(summary.costComplete).toBe(false);
    expect(summary.grossProfitMinor).toBe(7_500);
    expect(summary.grossMarginPercent).toBe(75);
    expect(summary.netOperatingMinor).toBe(6_500);
    // Stock purchases are reported but never subtracted (they reach profit through COGS).
    expect(summary.netOperatingMinor).toBe(summary.grossProfitMinor - summary.expensesMinor);
    expect(summary.expenseToSalesPercent).toBe(10);
    expect(summary.costCoveragePercent).toBe(60);
  });

  it('is safe with no sales', () => {
    const summary = summarizeFinance({ ...emptyFinanceInput(), expensesMinor: 500, expensesCount: 1 });
    expect(summary.averageOrderMinor).toBe(0);
    expect(summary.grossMarginPercent).toBeNull();
    expect(summary.expenseToSalesPercent).toBeNull();
    expect(summary.costComplete).toBe(true);
    expect(summary.netOperatingMinor).toBe(-500);
  });

  it('reports percentage change without dividing by zero', () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(50, 100)).toBe(-50);
    expect(percentChange(0, 0)).toBe(0);
    expect(percentChange(100, 0)).toBeNull();
    expect(percentChange(-50, -100)).toBe(50);
  });

  it('classifies shifts from the account name, then the Cairo opening hour', () => {
    expect(shiftTypeOf({ username: 'morning', openedAt: new Date('2026-12-09T20:00:00Z') })).toBe('MORNING');
    expect(shiftTypeOf({ username: 'night', openedAt: new Date('2026-12-09T08:00:00Z') })).toBe('NIGHT');
    expect(shiftTypeOf({ shiftName: 'الوردية المسائية', openedAt: new Date('2026-12-09T08:00:00Z') })).toBe('NIGHT');
    // 08:00 UTC = 10:00 Cairo → morning; 19:00 UTC = 21:00 Cairo → night.
    expect(shiftTypeOf({ username: 'cashier', openedAt: new Date('2026-12-09T08:00:00Z') })).toBe('MORNING');
    expect(shiftTypeOf({ username: 'cashier', openedAt: new Date('2026-12-09T19:00:00Z') })).toBe('NIGHT');
  });
});
