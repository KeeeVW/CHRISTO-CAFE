import { describe, expect, it } from 'vitest';
import type { AnalyticsReport, FinanceSummary } from '../lib/analytics';
import { buildReportCsv, FORMULAS } from './reports-page';

const summary: FinanceSummary = {
  salesCount: 2,
  revenueMinor: 11_000,
  costedRevenueMinor: 10_000,
  uncostedRevenueMinor: 1_000,
  cogsMinor: 1_400,
  grossProfitMinor: 8_600,
  grossMarginPercent: 86,
  expensesMinor: 2_500,
  expensesCount: 1,
  netOperatingMinor: 6_100,
  purchasesMinor: 30_000,
  purchasesCount: 1,
  averageOrderMinor: 5_500,
  costComplete: false,
  costCoveragePercent: 90.9,
  expenseToSalesPercent: 22.7,
};

function report(overrides: Partial<AnalyticsReport> = {}): AnalyticsReport {
  return {
    range: { from: '2026-12-01T06:00:00.000Z', to: '2026-12-11T06:00:00.000Z' },
    generatedAt: '2026-12-10T10:00:00.000Z',
    expensesFilterNote: '',
    summary,
    comparison: {
      from: '2026-11-01T06:00:00.000Z',
      to: '2026-11-11T06:00:00.000Z',
      summary: { ...summary, revenueMinor: 0, salesCount: 0, grossProfitMinor: 0, netOperatingMinor: 0 },
      change: {} as NonNullable<AnalyticsReport['comparison']>['change'],
    },
    byDay: [{ date: '2026-12-10', orders: 2, revenueMinor: 11_000, costedRevenueMinor: 10_000, cogsMinor: 1_400, quantity: 3, averageOrderMinor: 5_500, grossProfitMinor: 8_600, expensesMinor: 2_500 }],
    byHour: [],
    byWeekday: [],
    byPayment: [{ method: 'CASH', orders: 2, revenueMinor: 11_000, costedRevenueMinor: 10_000, cogsMinor: 1_400, quantity: 3 }],
    products: [{
      productId: 'p1', name: '=HYPERLINK("x")', categoryName: null, orders: 1, revenueMinor: 1_000, costedRevenueMinor: 0, cogsMinor: 0,
      quantity: 1, uncostedRevenueMinor: 1_000, costComplete: false, grossProfitMinor: null, grossMarginPercent: null,
    }],
    categories: [],
    shifts: [],
    shiftTypes: [],
    expensesByCategory: [{ categoryId: null, name: 'Utilities, water', amountMinor: 2_500, count: 1, sharePercent: 100 }],
    expensesByDay: [],
    inventoryConsumption: [],
    rankings: { bestSellers: [], slowSellers: [], unsoldProducts: [], unsoldProductCount: 0, mostProfitable: [], leastProfitable: [], lowMargin: [], missingCostProducts: [] },
    highlights: { bestProduct: null, bestCategory: null, peakHour: null, busiestWeekday: null },
    insights: [],
    ...overrides,
  };
}

describe('buildReportCsv', () => {
  const csv = buildReportCsv(report(), {
    title: 'CHRISTO CAFE — Sales & profitability report',
    rangeLabel: 'This month · Dec 1 – Dec 10',
    filters: ['Payment: Cash'],
    exportedAt: new Date('2026-12-10T12:30:00Z'),
  });
  const lines = csv.replace(/^﻿/, '').split('\r\n');

  it('starts with a UTF-8 BOM, the title, the range, the export timestamp and the filters', () => {
    expect(csv.startsWith('﻿')).toBe(true);
    expect(lines[0]).toBe('CHRISTO CAFE — Sales & profitability report');
    expect(lines[1]).toBe('Period,This month · Dec 1 – Dec 10');
    expect(lines[3]).toContain('2026-12-10T12:30:00.000Z');
    expect(lines[4]).toBe('Filters,Payment: Cash');
  });

  it('exports every documented formula with money in EGP and safe comparison against zero', () => {
    for (const formula of FORMULAS) expect(csv).toContain(formula.label);
    const revenue = lines.find((line) => line.startsWith('Total sales (revenue),'))!;
    expect(revenue.split(',').slice(1, 5)).toEqual(['110.00', '0.00', '110.00', 'new']);
    const net = lines.find((line) => line.startsWith('Net operating result,'))!;
    expect(net.split(',')[1]).toBe('61.00');
    // Count changes are plain numbers, never "'+1" text.
    const orders = lines.find((line) => line.startsWith('Orders,'))!;
    expect(orders.split(',')[3]).toMatch(/^-?\d+$/);
    expect(csv).not.toContain(",'+");
  });

  it('quotes commas and neutralises spreadsheet formulas in names', () => {
    expect(csv).toContain('"Utilities, water"');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).not.toMatch(/^=HYPERLINK/m);
  });
});
