import { describe, expect, it } from 'vitest';
import { remoteSaleToRecord, type RemoteSale } from './records';

describe('remoteSaleToRecord', () => {
  it('keeps the server receipt, table and line details for receipts and history', () => {
    const remote: RemoteSale = {
      id: 'sale-1',
      userId: 'cashier-1',
      shiftId: 'shift-1',
      receiptNumber: 4,
      occurredAt: '2026-12-09T22:42:52.486Z',
      orderType: 'DINE_IN',
      paymentMethod: 'CASH',
      customerName: 'Ahmed',
      tableNumber: 3,
      totalMinor: 14000,
      shift: { shiftNumber: 13, shiftName: 'Morning' },
      user: { displayName: 'Cashier', username: 'cashier' },
      lines: [{ id: 'line-1', productId: 'p-1', productNameSnapshot: 'Espresso', optionId: null, optionNameSnapshot: 'Large', quantity: '2', unitPriceMinor: 7000, lineTotalMinor: 14000 }],
    };

    expect(remoteSaleToRecord(remote)).toMatchObject({
      receiptNumber: 4,
      tableNumber: 3,
      shiftNumber: 13,
      shiftName: 'Morning',
      cashierName: 'Cashier',
      cashierUsername: 'cashier',
      lines: [{ id: 'line-1', productName: 'Espresso', optionName: 'Large', quantity: 2, unitPriceMinor: 7000, lineTotalMinor: 14000 }],
    });
  });
});
