import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSale } from '../lib/offline-db';

const mocks = vi.hoisted(() => ({
  localSales: [] as LocalSale[],
  update: vi.fn(async () => 1),
  api: vi.fn(),
}));

vi.mock('../lib/offline-db', () => ({
  localDb: {
    sales: {
      toArray: async () => mocks.localSales,
      update: mocks.update,
    },
  },
}));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: mocks.api,
}));
vi.mock('../lib/connectivity', () => ({ isServerReachable: () => true }));

import { loadSales } from './records-pages';

const deviceCopy: LocalSale = {
  id: 'sale-1',
  userId: 'cashier-1',
  shiftId: 'shift-1',
  provisionalReceiptNumber: 1,
  occurredAt: '2026-12-09T22:42:52.486Z',
  orderType: 'DINE_IN',
  paymentMethod: 'CASH',
  customerName: null,
  totalMinor: 14000,
  // Lines saved on the device before sync have no server ids.
  lines: [{ productId: 'p-1', productName: 'Espresso', optionId: null, optionName: null, quantity: 1, unitPriceMinor: 14000, lineTotalMinor: 14000 }],
  syncState: 'PENDING',
};

const serverCopy = {
  ...deviceCopy,
  receiptNumber: 1,
  provisionalReceiptNumber: undefined,
  shift: { shiftNumber: 13, shiftName: 'Morning' },
  user: { displayName: 'Cashier', username: 'cashier' },
  lines: [{ id: 'line-1', productId: 'p-1', productNameSnapshot: 'Espresso', optionId: null, optionNameSnapshot: null, quantity: '1', unitPriceMinor: 14000, lineTotalMinor: 14000 }],
};

describe('loadSales', () => {
  beforeEach(() => {
    mocks.localSales = [deviceCopy];
    mocks.update.mockClear();
    mocks.api.mockReset();
    mocks.api.mockResolvedValue([serverCopy]);
  });

  it('keeps the server line ids when the device also has a copy of the sale', async () => {
    const sale = (await loadSales('cashier-1', 'CASHIER'))[0]!;
    expect(sale.lines[0]?.id).toBe('line-1');
    expect(sale.receiptNumber).toBe(1);
    expect(sale.syncState).toBe('SYNCED');
    expect(sale.shiftNumber).toBe(13);
  });

  it('stores the server line ids on the device copy for offline use', async () => {
    await loadSales('cashier-1', 'CASHIER');
    expect(mocks.update).toHaveBeenCalledWith('sale-1', expect.objectContaining({
      syncState: 'SYNCED',
      receiptNumber: 1,
      lines: [expect.objectContaining({ id: 'line-1', productName: 'Espresso', quantity: 1 })],
    }));
  });
});
