import type { SafeUser, SyncEvent } from '@christo-cafe/contracts';
import { api } from './api';
import type { CatalogProduct, SaleRecord } from './records';

export type CartLine = {
  product: CatalogProduct;
  optionId: string | null;
  optionName: string | null;
  unitPriceMinor: number;
  quantity: number;
};

type SyncResult = { eventId: string; status: 'SYNCED' | 'CONFLICT'; message?: string; receiptNumber?: number };

export function lineTotalMinor(line: CartLine): number {
  return Math.round(line.unitPriceMinor * line.quantity);
}

/**
 * Sends one record to the server and waits for it to be saved. Every sale and shift change is
 * written straight to the database on this computer; nothing is kept aside on the device.
 * Each record has a fixed id, so sending the same record again never creates a duplicate.
 */
export async function sendRecord(event: SyncEvent): Promise<SyncResult> {
  const response = await api<{ results: SyncResult[] }>('/sync', {
    method: 'POST',
    body: JSON.stringify({ events: [event] }),
  });
  const result = response.results.find((item) => item.eventId === event.eventId);
  if (!result) throw new Error('The server did not confirm this record. Please try again.');
  if (result.status === 'CONFLICT') throw new Error(result.message ?? 'The record was not saved.');
  return result;
}

export async function openShift(user: SafeUser, openingCashMinor = 0): Promise<string> {
  if (user.role !== 'CASHIER') throw new Error('Only a cashier can open a shift');
  if (!Number.isSafeInteger(openingCashMinor) || openingCashMinor < 0 || openingCashMinor > 2_000_000_000) {
    throw new Error('Opening cash must be a supported zero or positive amount');
  }
  const id = crypto.randomUUID();
  await sendRecord({
    eventId: crypto.randomUUID(),
    actorId: user.id,
    type: 'SHIFT_OPEN',
    occurredAt: new Date().toISOString(),
    payload: { id, openingCashMinor, openingNote: `Opening cash: ${(openingCashMinor / 100).toFixed(2)} EGP` },
  });
  return id;
}

export async function closeShift(user: SafeUser, shiftId: string, note?: string): Promise<void> {
  await sendRecord({
    eventId: crypto.randomUUID(),
    actorId: user.id,
    type: 'SHIFT_CLOSE',
    occurredAt: new Date().toISOString(),
    payload: { id: shiftId, ...(note ? { note } : {}) },
  });
}

/** Ids of one sale attempt; reused when the cashier retries after a failed connection. */
export type SaleAttempt = { eventId: string; saleId: string; occurredAt: string };

export function newSaleAttempt(): SaleAttempt {
  return { eventId: crypto.randomUUID(), saleId: crypto.randomUUID(), occurredAt: new Date().toISOString() };
}

export async function completeSale(
  user: SafeUser,
  shift: { id: string; shiftNumber?: number; shiftName?: string },
  paymentMethod: 'CASH' | 'INSTAPAY',
  cart: CartLine[],
  details: {
    customerName?: string;
    orderType?: 'DINE_IN' | 'TAKEAWAY';
    tableNumber?: number | null;
    heldOrderId?: string | null;
  } = {},
  attempt: SaleAttempt = newSaleAttempt(),
): Promise<SaleRecord> {
  if (user.role !== 'CASHIER') throw new Error('Only cashier accounts can complete sales');
  if (!cart.length) throw new Error('Add at least one product to the sale');
  if (paymentMethod !== 'CASH' && paymentMethod !== 'INSTAPAY') {
    throw new Error('Select a payment method before completing the sale');
  }
  const customerName = details.customerName?.trim() || null;
  if (customerName && customerName.length > 120) {
    throw new Error('Customer or table name must be 120 characters or fewer');
  }
  const orderType = details.orderType ?? 'DINE_IN';
  const tableNumber = details.tableNumber ?? null;
  const result = await sendRecord({
    eventId: attempt.eventId,
    actorId: user.id,
    type: 'SALE',
    occurredAt: attempt.occurredAt,
    payload: {
      id: attempt.saleId,
      shiftId: shift.id,
      orderType,
      paymentMethod,
      customerName,
      tableNumber,
      heldOrderId: details.heldOrderId ?? null,
      lines: cart.map((line) => ({
        productId: line.product.id,
        optionId: line.optionId,
        optionName: line.optionName,
        quantity: line.quantity.toFixed(3).replace(/\.?0+$/, ''),
        cachedUnitPriceMinor: line.unitPriceMinor,
      })),
    },
  });
  if (result.receiptNumber === undefined) throw new Error('The server did not return a receipt number.');
  return {
    id: attempt.saleId,
    userId: user.id,
    shiftId: shift.id,
    receiptNumber: result.receiptNumber,
    shiftNumber: shift.shiftNumber,
    shiftName: shift.shiftName,
    cashierName: user.displayName,
    cashierUsername: user.username,
    occurredAt: attempt.occurredAt,
    orderType,
    paymentMethod,
    customerName,
    tableNumber,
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
  };
}
