import type { SafeUser, SyncEvent } from '@christo-cafe/contracts';
import { enqueueEvent, localDb, scheduleBackgroundSync, type CatalogProduct, type LocalReturn, type LocalSale, type LocalShift } from './offline-db';

export type CartLine = {
  product: CatalogProduct;
  optionId: string | null;
  optionName: string | null;
  unitPriceMinor: number;
  quantity: number;
};

export function lineTotalMinor(line: CartLine): number {
  return Math.round(line.unitPriceMinor * line.quantity);
}

export async function openShift(user: SafeUser, openingCashMinor = 0): Promise<LocalShift> {
  if (user.role !== 'CASHIER') throw new Error('Only a cashier can open a shift');
  if (!Number.isSafeInteger(openingCashMinor) || openingCashMinor < 0 || openingCashMinor > 2_000_000_000) {
    throw new Error('Opening cash must be a supported zero or positive amount');
  }
  const openingNote = `Opening cash: ${(openingCashMinor / 100).toFixed(2)} EGP`;
  const shift: LocalShift = {
    id: crypto.randomUUID(),
    userId: user.id,
    displayName: user.displayName,
    username: user.username,
    openedAt: new Date().toISOString(),
    closedAt: null,
    syncState: 'PENDING',
    openingCashMinor,
    openingNote,
  };
  const event: SyncEvent = {
    eventId: crypto.randomUUID(),
    actorId: user.id,
    type: 'SHIFT_OPEN',
    occurredAt: shift.openedAt,
    payload: { id: shift.id, openingCashMinor, openingNote },
  };
  await localDb.transaction('rw', localDb.outbox, localDb.shifts, async () => {
    const active = await localDb.shifts.filter((item) => item.closedAt === null).first();
    if (active) throw new Error('A shift is already open on this device');
    await localDb.outbox.add({
      eventId: event.eventId,
      userId: user.id,
      event,
      state: 'PENDING',
      createdAt: shift.openedAt,
      attempts: 0,
    });
    await localDb.shifts.add(shift);
  });
  void scheduleBackgroundSync().catch((error: unknown) => {
    console.warn('Could not schedule background synchronization; shift remains saved locally.', error);
  });
  return shift;
}

export async function closeShift(
  user: SafeUser,
  shift: LocalShift,
  note?: string,
): Promise<void> {
  await localDb.transaction('rw', localDb.outbox, localDb.shifts, async () => {
    const currentShift = await localDb.shifts.get(shift.id);
    if (!currentShift || currentShift.userId !== user.id) {
      throw new Error('You can only close your own saved shift');
    }
    if (currentShift.closedAt) throw new Error('This shift is already closed');
    const closedAt = new Date().toISOString();
    const event: SyncEvent = {
      eventId: crypto.randomUUID(),
      actorId: user.id,
      type: 'SHIFT_CLOSE',
      occurredAt: closedAt,
      payload: { id: currentShift.id, note },
    };
    await localDb.outbox.add({
      eventId: event.eventId,
      userId: user.id,
      event,
      state: 'PENDING',
      createdAt: closedAt,
      attempts: 0,
    });
    await localDb.shifts.update(currentShift.id, { closedAt, syncState: 'PENDING' });
  });
  void scheduleBackgroundSync().catch((error: unknown) => {
    console.warn('Could not schedule background synchronization; shift remains saved locally.', error);
  });
}

export async function completeSale(
  user: SafeUser,
  shiftId: string,
  paymentMethod: 'CASH' | 'INSTAPAY',
  cart: CartLine[],
  customerName?: string,
  shift?: { shiftNumber?: number; shiftName?: string },
  orderType: 'DINE_IN' | 'TAKEAWAY' = 'DINE_IN',
): Promise<LocalSale> {
  if (user.role !== 'CASHIER') throw new Error('Only cashier accounts can complete sales');
  if (!cart.length) throw new Error('Add at least one product to the sale');
  if (paymentMethod !== 'CASH' && paymentMethod !== 'INSTAPAY') {
    throw new Error('Select a payment method before completing the sale');
  }
  const normalizedCustomerName = customerName?.trim() || null;
  if (normalizedCustomerName && normalizedCustomerName.length > 120) {
    throw new Error('Customer or table name must be 120 characters or fewer');
  }
  const id = crypto.randomUUID();
  const occurredAt = new Date().toISOString();
  const lines = cart.map((line) => ({
    productId: line.product.id,
    optionId: line.optionId,
    quantity: line.quantity.toFixed(3).replace(/\.?0+$/, ''),
    cachedUnitPriceMinor: line.unitPriceMinor,
  }));
  const localSale: LocalSale = {
    id,
    userId: user.id,
    shiftId,
    shiftNumber: shift?.shiftNumber,
    shiftName: shift?.shiftName,
    cashierName: user.displayName,
    cashierUsername: user.username,
    occurredAt,
    orderType,
    paymentMethod,
    customerName: normalizedCustomerName,
    totalMinor: cart.reduce((sum, line) => sum + lineTotalMinor(line), 0),
    lines: cart.map((line) => ({
      productId: line.product.id,
      productName: line.product.name,
      optionId: line.optionId,
      optionName: line.optionName,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: lineTotalMinor(line),
    })),
    syncState: 'PENDING',
  };
  const event: SyncEvent = {
    eventId: crypto.randomUUID(),
    actorId: user.id,
    type: 'SALE',
    occurredAt,
    payload: {
      id,
      shiftId,
      orderType,
      paymentMethod,
      customerName: normalizedCustomerName,
      lines,
    },
  };
  await enqueueEvent(user.id, event, localSale);
  return localSale;
}

export async function recordReturn(
  user: SafeUser,
  input: {
    amountMinor: number;
    reason: string;
    saleId: string | null;
    saleLineId: string | null;
    productId: string | null;
    returnedQuantity: number | null;
    shiftId: string | null;
  },
): Promise<LocalReturn> {
  if (user.role !== 'CASHIER' && user.role !== 'ADMIN') {
    throw new Error('Only administrators and cashiers can record a return');
  }
  const id = crypto.randomUUID();
  const occurredAt = new Date().toISOString();
  const result: LocalReturn = {
    id,
    userId: user.id,
    shiftId: input.shiftId,
    saleId: input.saleId,
    saleLineId: input.saleLineId,
    productId: input.productId,
    returnedQuantity: input.returnedQuantity,
    amountMinor: input.amountMinor,
    reason: input.reason.trim(),
    occurredAt,
    syncState: 'PENDING',
  };
  const event: SyncEvent = {
    eventId: crypto.randomUUID(),
    actorId: user.id,
    type: 'RETURN',
    occurredAt,
    payload: {
      id,
      amountMinor: input.amountMinor,
      reason: input.reason.trim(),
      saleId: input.saleId,
      saleLineId: input.saleLineId,
      productId: input.productId,
      returnedQuantity: input.returnedQuantity == null ? undefined : input.returnedQuantity.toFixed(3).replace(/\.?0+$/, ''),
      shiftId: input.shiftId,
    },
  };
  await enqueueEvent(user.id, event, result);
  return result;
}
