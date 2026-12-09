import Dexie, { type EntityTable } from 'dexie';
import type { PaymentMethod, SafeUser, SyncEvent } from '@christo-cafe/contracts';

export type SyncState = 'PENDING' | 'SYNCING' | 'SYNCED' | 'CONFLICT';

export type CatalogProduct = {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  basePriceMinor: number | null;
  category: { id: string; name: string } | null;
  options: Array<{ id: string; name: string; priceAdjustmentMinor: number }>;
};

export type LocalSaleLine = {
  id?: string;
  productId: string;
  productName: string;
  optionId: string | null;
  optionName: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
};

export type LocalSale = {
  id: string;
  userId: string;
  shiftId: string;
  receiptNumber?: number;
  provisionalReceiptNumber?: number;
  shiftNumber?: number;
  shiftName?: string;
  cashierName?: string;
  cashierUsername?: string;
  occurredAt: string;
  orderType: 'DINE_IN' | 'TAKEAWAY';
  paymentMethod?: PaymentMethod | null;
  customerName?: string | null;
  totalMinor: number;
  lines: LocalSaleLine[];
  syncState: SyncState;
};

export type LocalReturn = {
  id: string;
  userId: string;
  shiftId: string | null;
  saleId: string | null;
  saleLineId?: string | null;
  productId: string | null;
  returnedQuantity?: number | null;
  amountMinor: number;
  reason: string;
  occurredAt: string;
  syncState: SyncState;
};

export type LocalShift = {
  id: string;
  userId: string;
  displayName: string;
  username?: string;
  openedAt: string;
  closedAt: string | null;
  openingCashMinor?: number;
  openingNote?: string;
  syncState: SyncState;
  shiftNumber?: number;
  salesCount?: number;
  salesTotalMinor?: number;
  returnsCount?: number;
  returnTotalMinor?: number;
  grossProfitMinor?: number | null;
  salesWithMissingCost?: number;
  pendingRecordCount?: number;
};

export type OutboxEntry = {
  eventId: string;
  userId: string;
  event: SyncEvent;
  state: SyncState;
  createdAt: string;
  attempts: number;
  message?: string;
};

export type OfflineCredential = SafeUser & {
  salt: string;
  verifier: string;
};

class CafeDatabase extends Dexie {
  offlineUsers!: EntityTable<OfflineCredential, 'id'>;
  catalog!: EntityTable<CatalogProduct, 'id'>;
  sales!: EntityTable<LocalSale, 'id'>;
  returns!: EntityTable<LocalReturn, 'id'>;
  shifts!: EntityTable<LocalShift, 'id'>;
  outbox!: EntityTable<OutboxEntry, 'eventId'>;

  constructor() {
    super('christo-cafe-local');
    this.version(1).stores({
      offlineUsers: 'id, username',
      catalog: 'id, name',
      sales: 'id, occurredAt, shiftId, userId, syncState',
      returns: 'id, occurredAt, userId, syncState',
      shifts: 'id, userId, openedAt, closedAt, syncState',
      outbox: 'eventId, userId, state, createdAt',
    });
    this.version(2).stores({
      offlineUsers: 'id, username',
      catalog: 'id, name',
      sales: 'id, occurredAt, shiftId, userId, syncState',
      returns: 'id, occurredAt, userId, syncState',
      shifts: 'id, userId, openedAt, closedAt, syncState',
      outbox: 'eventId, userId, state, createdAt',
    });
  }
}

export const localDb = new CafeDatabase();

export async function clearLocalBusinessTransactions(): Promise<void> {
  await localDb.transaction('rw', localDb.sales, localDb.returns, localDb.shifts, localDb.outbox, async () => {
    await Promise.all([
      localDb.sales.clear(),
      localDb.returns.clear(),
      localDb.shifts.clear(),
      localDb.outbox.clear(),
    ]);
  });
}

export async function scheduleBackgroundSync(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.ready;
  const backgroundSync = (registration as ServiceWorkerRegistration & {
    sync?: { register: (tag: string) => Promise<void> };
  }).sync;
  if (backgroundSync) await backgroundSync.register('christo-cafe-outbox');
}

function toBase64(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function toArrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

async function derivePasswordVerifier(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(password)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: toArrayBuffer(salt), iterations: 310_000 },
    key,
    256,
  );
  return toBase64(bits);
}

export async function cacheOfflineCredential(user: SafeUser, password: string): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const verifier = await derivePasswordVerifier(password, salt);
  await localDb.offlineUsers.put({
    ...user,
    salt: toBase64(toArrayBuffer(salt)),
    verifier,
  });
}

export async function verifyOfflineCredential(
  username: string,
  password: string,
): Promise<SafeUser | null> {
  const normalized = username.trim().toLowerCase();
  const user = await localDb.offlineUsers.where('username').equals(normalized).first();
  if (!user) return null;
  const verifier = await derivePasswordVerifier(password, fromBase64(user.salt));
  const expected = fromBase64(user.verifier);
  const actual = fromBase64(verifier);
  if (expected.length !== actual.length) return null;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= expected[index]! ^ actual[index]!;
  }
  if (mismatch !== 0) return null;
  return { id: user.id, username: user.username, displayName: user.displayName, role: user.role };
}

export async function enqueueEvent(
  userId: string,
  event: SyncEvent,
  localRecord: LocalSale | LocalReturn | LocalShift,
): Promise<void> {
  await localDb.transaction(
    'rw',
    localDb.outbox,
    localDb.sales,
    localDb.returns,
    localDb.shifts,
    async () => {
    if ('totalMinor' in localRecord) {
      const shiftSales = await localDb.sales.where('shiftId').equals(localRecord.shiftId).toArray();
      localRecord.provisionalReceiptNumber = shiftSales.reduce(
        (maximum, sale) => Math.max(maximum, sale.provisionalReceiptNumber ?? sale.receiptNumber ?? 0),
        0,
      ) + 1;
    }
    await localDb.outbox.add({
      eventId: event.eventId,
      userId,
      event,
      state: 'PENDING',
      createdAt: new Date().toISOString(),
      attempts: 0,
    });
    if ('totalMinor' in localRecord) await localDb.sales.add(localRecord);
    else if ('amountMinor' in localRecord) await localDb.returns.add(localRecord);
    else await localDb.shifts.add(localRecord);
    },
  );
  void scheduleBackgroundSync().catch((error: unknown) => {
    console.warn('Could not schedule background synchronization; records remain saved locally.', error);
  });
}
