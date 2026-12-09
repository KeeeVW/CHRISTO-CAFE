import { describe, expect, it } from 'vitest';
import type { LocalReturn, LocalSale, LocalShift } from '../lib/offline-db';
import { cairoGreeting, mergePendingOverview, type Overview } from './dashboard-page';

const baseline: Overview = {
  businessDate: '2026-10-24',
  month: '2026-10',
  activeShift: {
    id: 'shift-1',
    shiftName: 'Morning',
    shiftNumber: 12,
    openedAt: '2026-10-24T06:00:00.000Z',
    closedAt: null,
    openedBy: 'cashier-1',
  },
  currentShift: {
    salesCount: 2,
    salesTotalMinor: 10000,
    returnsCount: 0,
    returnTotalMinor: 0,
    grossProfitMinor: 4000,
    topProducts: [{ productId: 'coffee', productName: 'Coffee', quantity: '2', salesMinor: 10000 }],
  },
  businessDay: {
    salesCount: 4,
    salesTotalMinor: 20000,
    returnsCount: 1,
    returnTotalMinor: 500,
    grossProfitMinor: 8000,
    topProducts: [],
  },
  monthToDate: {
    salesCount: 10,
    salesTotalMinor: 50000,
    returnsCount: 2,
    returnTotalMinor: 1000,
    grossProfitMinor: 20000,
    topProducts: [],
  },
};

const shift: LocalShift = {
  id: 'shift-1',
  userId: 'cashier-1',
  displayName: 'Morning',
  openedAt: '2026-10-24T06:00:00.000Z',
  closedAt: null,
  syncState: 'PENDING',
  shiftNumber: 12,
};

const sale: LocalSale = {
  id: 'sale-1',
  userId: 'cashier-1',
  shiftId: 'shift-1',
  occurredAt: '2026-10-24T12:00:00.000Z',
  orderType: 'TAKEAWAY',
  totalMinor: 1500,
  syncState: 'PENDING',
  lines: [{
    productId: 'coffee',
    productName: 'Coffee',
    optionId: null,
    optionName: null,
    quantity: 1,
    unitPriceMinor: 1500,
    lineTotalMinor: 1500,
  }],
};

const returnRecord: LocalReturn = {
  id: 'return-1',
  userId: 'cashier-1',
  shiftId: 'shift-1',
  saleId: 'sale-1',
  productId: 'coffee',
  amountMinor: 200,
  reason: 'Test return',
  occurredAt: '2026-10-24T12:05:00.000Z',
  syncState: 'PENDING',
};

describe('mergePendingOverview', () => {
  it('includes locally saved sale and return in shift, business-day, and monthly metrics', () => {
    const merged = mergePendingOverview(
      baseline,
      'cashier-1',
      'CASHIER',
      [shift],
      [sale],
      [returnRecord],
    );

    expect(merged.currentShift.salesCount).toBe(3);
    expect(merged.currentShift.salesTotalMinor).toBe(11500);
    expect(merged.currentShift.returnsCount).toBe(1);
    expect(merged.currentShift.returnTotalMinor).toBe(200);
    expect(merged.currentShift.grossProfitMinor).toBeNull();
    expect(merged.currentShift.topProducts[0]).toMatchObject({ productId: 'coffee', quantity: '3' });
    expect(merged.businessDay).toMatchObject({
      salesCount: 5,
      salesTotalMinor: 21500,
      returnsCount: 2,
      returnTotalMinor: 700,
    });
    expect(merged.monthToDate).toMatchObject({
      salesCount: 11,
      salesTotalMinor: 51500,
      returnsCount: 3,
      returnTotalMinor: 1200,
    });
  });

  it('does not add synchronized local records again after server reconciliation', () => {
    const reconciledServer = {
      ...baseline,
      currentShift: {
        ...baseline.currentShift,
        salesCount: 3,
        salesTotalMinor: 11500,
        returnsCount: 1,
        returnTotalMinor: 200,
        grossProfitMinor: 4000,
      },
      businessDay: {
        ...baseline.businessDay!,
        salesCount: 5,
        salesTotalMinor: 21500,
        returnsCount: 2,
        returnTotalMinor: 700,
      },
      monthToDate: {
        ...baseline.monthToDate!,
        salesCount: 11,
        salesTotalMinor: 51500,
        returnsCount: 3,
        returnTotalMinor: 1200,
      },
    };
    const merged = mergePendingOverview(
      reconciledServer,
      'cashier-1',
      'CASHIER',
      [shift],
      [{ ...sale, syncState: 'SYNCED' }],
      [{ ...returnRecord, syncState: 'SYNCED' }],
    );

    expect(merged.currentShift).toEqual(reconciledServer.currentShift);
    expect(merged.businessDay).toEqual(reconciledServer.businessDay);
    expect(merged.monthToDate).toEqual(reconciledServer.monthToDate);
  });

  it('suppresses a remotely active shift that has already been closed locally pending sync', () => {
    const merged = mergePendingOverview(
      baseline,
      'cashier-1',
      'CASHIER',
      [{ ...shift, closedAt: '2026-10-24T13:00:00.000Z' }],
      [],
      [],
    );

    expect(merged.activeShift).toBeNull();
    expect(merged.currentShift.salesCount).toBe(0);
  });

  it('shows a shift opened locally before its sync response arrives', () => {
    const merged = mergePendingOverview(
      { ...baseline, activeShift: null },
      'cashier-1',
      'CASHIER',
      [shift],
      [sale],
      [],
    );

    expect(merged.activeShift?.id).toBe('shift-1');
    expect(merged.currentShift.salesCount).toBe(1);
  });

  it('does not leak another cashier’s pending records into a cashier overview', () => {
    const merged = mergePendingOverview(
      baseline,
      'cashier-1',
      'CASHIER',
      [],
      [{ ...sale, userId: 'cashier-2' }],
      [{ ...returnRecord, userId: 'cashier-2' }],
    );

    expect(merged.currentShift).toEqual(baseline.currentShift);
  });

  it('uses the Cairo 08:00 business-day boundary while preserving calendar-month totals', () => {
    const priorBusinessDaySale = {
      ...sale,
      id: 'sale-before-cairo-boundary',
      occurredAt: '2026-10-24T04:59:59.000Z',
    };
    const merged = mergePendingOverview(
      baseline,
      'cashier-1',
      'CASHIER',
      [shift],
      [priorBusinessDaySale],
      [],
    );

    expect(merged.businessDay?.salesCount).toBe(4);
    expect(merged.businessDay?.salesTotalMinor).toBe(20000);
    expect(merged.monthToDate?.salesCount).toBe(11);
    expect(merged.monthToDate?.salesTotalMinor).toBe(51500);
  });
});

describe('cairoGreeting', () => {
  it('uses Cairo local hours', () => {
    // Cairo is UTC+2 in December.
    expect(cairoGreeting(new Date('2026-12-09T22:45:00Z'))).toBe('Good evening'); // 00:45
    expect(cairoGreeting(new Date('2026-12-10T07:00:00Z'))).toBe('Good morning'); // 09:00
    expect(cairoGreeting(new Date('2026-12-10T12:00:00Z'))).toBe('Good afternoon'); // 14:00
    expect(cairoGreeting(new Date('2026-12-10T17:30:00Z'))).toBe('Good evening'); // 19:30
  });
});
