import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closeShift, completeSale, newSaleAttempt, openShift } from './business-actions';
import { api } from './api';

vi.mock('./api', () => ({ api: vi.fn() }));

const cashier = {
  id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
  username: 'cashier',
  displayName: 'Cashier',
  role: 'CASHIER' as const,
};

type SentEvent = { eventId: string; type: string; occurredAt: string; payload: Record<string, unknown> };
function sentEvents(): SentEvent[] {
  return vi.mocked(api).mock.calls.map(([, options]) => (JSON.parse(String(options?.body)) as { events: SentEvent[] }).events[0]!);
}

function answer(result: { status: 'SYNCED' | 'CONFLICT'; message?: string; receiptNumber?: number }) {
  vi.mocked(api).mockImplementation(async (_path, options) => {
    const { events } = JSON.parse(String(options?.body)) as { events: SentEvent[] };
    return { results: [{ eventId: events[0]!.eventId, ...result }] };
  });
}

beforeEach(() => {
  vi.mocked(api).mockReset();
});

describe('shift records are saved directly on the server', () => {
  it('sends the opening cash and returns the new shift id', async () => {
    answer({ status: 'SYNCED' });

    const id = await openShift(cashier, 12550);

    const [event] = sentEvents();
    expect(api).toHaveBeenCalledWith('/sync', expect.objectContaining({ method: 'POST' }));
    expect(event).toMatchObject({ type: 'SHIFT_OPEN', payload: { id, openingCashMinor: 12550, openingNote: 'Opening cash: 125.50 EGP' } });
  });

  it('reports the server refusal instead of pretending the shift was closed', async () => {
    answer({ status: 'CONFLICT', message: 'This shift is already closed' });

    await expect(closeShift(cashier, 'shift-id')).rejects.toThrow('This shift is already closed');
    expect(sentEvents()[0]).toMatchObject({ type: 'SHIFT_CLOSE', payload: { id: 'shift-id' } });
  });
});

describe('sales', () => {
  const product = { id: 'product-id', name: 'Coffee', sku: null, description: null, basePriceMinor: 1250, category: null, options: [] };
  const cart = [{ product, optionId: null, optionName: null, unitPriceMinor: 1250, quantity: 2 }];

  it.each([
    ['CASH', 'Ahmed'],
    ['INSTAPAY', ''],
  ] as const)('records payment %s with customer name "%s" and returns the server receipt number', async (method, name) => {
    answer({ status: 'SYNCED', receiptNumber: 42 });

    const sale = await completeSale(cashier, { id: 'shift-id', shiftNumber: 7 }, method, cart, { customerName: name, tableNumber: 4 });

    expect(sale).toMatchObject({ receiptNumber: 42, paymentMethod: method, customerName: name || null, tableNumber: 4, totalMinor: 2500, shiftNumber: 7 });
    expect(sentEvents()[0]!.payload).toMatchObject({
      shiftId: 'shift-id',
      paymentMethod: method,
      customerName: name || null,
      tableNumber: 4,
      heldOrderId: null,
      lines: [{ productId: 'product-id', quantity: '2', cachedUnitPriceMinor: 1250 }],
    });
  });

  it('pays an open bill by sending its id with the sale', async () => {
    answer({ status: 'SYNCED', receiptNumber: 3 });
    await completeSale(cashier, { id: 'shift-id' }, 'CASH', cart, { heldOrderId: '6f1f8a52-5f7a-4f43-9f73-2f2d3c1f8e11' });
    expect(sentEvents()[0]!.payload.heldOrderId).toBe('6f1f8a52-5f7a-4f43-9f73-2f2d3c1f8e11');
  });

  it('reuses the same ids when a failed sale is retried, so it is never recorded twice', async () => {
    const attempt = newSaleAttempt();
    vi.mocked(api).mockRejectedValueOnce(new Error('Cannot reach the server'));
    await expect(completeSale(cashier, { id: 'shift-id' }, 'CASH', cart, {}, attempt)).rejects.toThrow('Cannot reach the server');
    answer({ status: 'SYNCED', receiptNumber: 9 });
    await completeSale(cashier, { id: 'shift-id' }, 'CASH', cart, {}, attempt);

    const [first, second] = sentEvents();
    expect(second!.eventId).toBe(first!.eventId);
    expect(second!.payload.id).toBe(first!.payload.id);
  });

  it('keeps the cart when the server refuses the sale', async () => {
    answer({ status: 'CONFLICT', message: 'This bill was already paid' });
    await expect(completeSale(cashier, { id: 'shift-id' }, 'CASH', cart)).rejects.toThrow('This bill was already paid');
  });

  it('rejects a sale without a payment method', async () => {
    await expect(completeSale(cashier, { id: 'shift-id' }, '' as 'CASH', cart)).rejects.toThrow('Select a payment method');
    expect(api).not.toHaveBeenCalled();
  });
});
