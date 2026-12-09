import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueEvent, type LocalShift, type OutboxEntry } from './offline-db';
import { closeShift, completeSale, openShift } from './business-actions';

const database = vi.hoisted(() => {
  const shifts = new Map<string, LocalShift>();
  const outbox = new Map<string, OutboxEntry>();
  const shiftsTable = {
    filter: vi.fn((predicate: (shift: LocalShift) => boolean) => ({
      first: vi.fn(async () => [...shifts.values()].find(predicate)),
    })),
    add: vi.fn(async (shift: LocalShift) => {
      shifts.set(shift.id, shift);
    }),
    get: vi.fn(async (id: string) => shifts.get(id)),
    update: vi.fn(async (id: string, changes: Partial<LocalShift>) => {
      const shift = shifts.get(id);
      if (!shift) return 0;
      shifts.set(id, { ...shift, ...changes });
      return 1;
    }),
  };
  const outboxTable = {
    add: vi.fn(async (entry: OutboxEntry) => {
      outbox.set(entry.eventId, entry);
    }),
  };
  return {
    shifts,
    outbox,
    localDb: {
      shifts: shiftsTable,
      outbox: outboxTable,
      transaction: vi.fn(async (
        _mode: string,
        _outbox: typeof outboxTable,
        _shifts: typeof shiftsTable,
        callback: () => Promise<unknown>,
      ) => callback()),
    },
  };
});

vi.mock('./offline-db', () => ({
  localDb: database.localDb,
  enqueueEvent: vi.fn(),
  scheduleBackgroundSync: vi.fn().mockResolvedValue(undefined),
}));

const cashier = {
  id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
  username: 'cashier',
  displayName: 'Cashier',
  role: 'CASHIER' as const,
};

describe('offline shift operations', () => {
  beforeEach(() => {
    database.shifts.clear();
    database.outbox.clear();
    vi.clearAllMocks();
  });

  it('persists only one open shift when repeated', async () => {
    await openShift(cashier);

    await expect(openShift(cashier)).rejects.toThrow('A shift is already open on this device');

    expect(database.shifts.size).toBe(1);
    expect(database.outbox.size).toBe(1);
    const event = [...database.outbox.values()][0]!.event;
    expect(event.actorId).toBe(cashier.id);
    expect(event.payload.id).toBe([...database.shifts.keys()][0]);
    expect(event.payload).toEqual(expect.objectContaining({
      openingCashMinor: 0,
      openingNote: 'Opening cash: 0.00 EGP',
    }));
  });

  it('queues and stores the numeric opening cash amount', async () => {
    const shift = await openShift(cashier, 12550);
    const event = [...database.outbox.values()][0]!.event;

    expect(shift.openingCashMinor).toBe(12550);
    expect(event.type).toBe('SHIFT_OPEN');
    if (event.type === 'SHIFT_OPEN') {
      expect(event.payload.openingCashMinor).toBe(12550);
    }
  });

  it('persists a single close and rejects another close from a stale shift snapshot', async () => {
    const shift = await openShift(cashier);

    await closeShift(cashier, shift);
    await expect(closeShift(cashier, shift)).rejects.toThrow('This shift is already closed');

    expect(database.shifts.get(shift.id)?.closedAt).not.toBeNull();
    expect([...database.outbox.values()].filter((entry) => entry.event.type === 'SHIFT_CLOSE')).toHaveLength(1);
  });

  it('allows a new shift after closing one whose opening is still pending sync', async () => {
    const first = await openShift(cashier);
    await closeShift(cashier, first);

    const second = await openShift(cashier);

    expect(second.id).not.toBe(first.id);
    expect(database.shifts.size).toBe(2);
  });
});

describe('offline sale details', () => {
  const product = {
    id: 'product-id',
    name: 'Coffee',
    sku: null,
    description: null,
    basePriceMinor: 1250,
    category: null,
    options: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['CASH', 'Ahmed'],
    ['INSTAPAY', 'Ahmed'],
    ['CASH', ''],
  ] as const)('saves payment %s and optional customer name %s to the local sale and sync event', async (method, name) => {
    const sale = await completeSale(cashier, 'shift-id', method, [{
      product,
      optionId: null,
      optionName: null,
      unitPriceMinor: 1250,
      quantity: 1,
    }], name);

    expect(sale.paymentMethod).toBe(method);
    expect(sale.customerName).toBe(name || null);
    expect(sale.totalMinor).toBe(1250);
    expect(vi.mocked(enqueueEvent)).toHaveBeenCalledWith(
      cashier.id,
      expect.objectContaining({
        type: 'SALE',
        payload: expect.objectContaining({
          paymentMethod: method,
          customerName: name || null,
        }),
      }),
      sale,
    );
  });

  it('rejects a sale without a payment method', async () => {
    await expect(completeSale(cashier, 'shift-id', '' as 'CASH', [{
      product,
      optionId: null,
      optionName: null,
      unitPriceMinor: 1250,
      quantity: 1,
    }])).rejects.toThrow('Select a payment method');
  });
});
