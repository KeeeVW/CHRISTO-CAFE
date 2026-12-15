import Dexie, { type Table } from 'dexie';
import type { SyncEvent } from '@christo-cafe/contracts';
import { api } from './api';

/**
 * Earlier versions saved sales and shift changes in the browser first when the server did not
 * answer. That mode is gone: everything is written straight to the server. This module only
 * sends records that an earlier version may still hold in this browser, once, for the cashier
 * who made them, and then removes the old browser storage.
 */

const DATABASE = 'christo-cafe-local';

type LegacyEntry = {
  eventId: string;
  userId: string;
  event: SyncEvent;
  state: 'PENDING' | 'SYNCING' | 'SYNCED' | 'CONFLICT' | 'DISMISSED';
  createdAt: string;
  attempts: number;
  message?: string;
};

class LegacyDatabase extends Dexie {
  outbox!: Table<LegacyEntry, string>;

  constructor() {
    super(DATABASE);
    const stores = {
      offlineUsers: 'id, username',
      catalog: 'id, name',
      sales: 'id, occurredAt, shiftId, userId, syncState',
      returns: 'id, occurredAt, userId, syncState',
      shifts: 'id, userId, openedAt, closedAt, syncState',
      outbox: 'eventId, userId, state, createdAt',
    };
    this.version(1).stores(stores);
    this.version(2).stores(stores);
  }
}

export type LegacyDrainResult = {
  sent: number;
  failed: Array<{ eventId: string; type: string; occurredAt: string; message: string }>;
};

const open = (state: LegacyEntry['state']) => state === 'PENDING' || state === 'SYNCING';

/** Sends this cashier's waiting records; removes the old storage when nothing is left. */
export async function drainLegacyOutbox(userId: string): Promise<LegacyDrainResult> {
  const result: LegacyDrainResult = { sent: 0, failed: [] };
  if (typeof indexedDB === 'undefined' || !(await Dexie.exists(DATABASE))) return result;
  const db = new LegacyDatabase();
  try {
    const entries = (await db.outbox.where('userId').equals(userId).toArray())
      .filter((entry) => open(entry.state) || entry.state === 'CONFLICT')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const entry of entries) {
      const response = await api<{ results: Array<{ eventId: string; status: 'SYNCED' | 'CONFLICT'; message?: string }> }>('/sync', {
        method: 'POST',
        body: JSON.stringify({ events: [entry.event] }),
      });
      const outcome = response.results.find((item) => item.eventId === entry.eventId);
      if (outcome?.status === 'SYNCED') {
        await db.outbox.update(entry.eventId, { state: 'SYNCED', message: undefined });
        result.sent += 1;
      } else {
        const message = outcome?.message ?? 'The server did not accept this record.';
        await db.outbox.update(entry.eventId, { state: 'CONFLICT', message });
        result.failed.push({ eventId: entry.eventId, type: entry.event.type, occurredAt: entry.event.occurredAt, message });
      }
    }
    await removeIfFinished(db);
    return result;
  } finally {
    db.close();
  }
}

/** The cashier has seen the records that could not be saved; stop showing them. */
export async function dismissLegacyFailures(userId: string): Promise<void> {
  if (typeof indexedDB === 'undefined' || !(await Dexie.exists(DATABASE))) return;
  const db = new LegacyDatabase();
  try {
    await db.outbox.where('userId').equals(userId).filter((entry) => entry.state === 'CONFLICT').modify({ state: 'DISMISSED' });
    await removeIfFinished(db);
  } finally {
    db.close();
  }
}

async function removeIfFinished(db: LegacyDatabase): Promise<void> {
  const remaining = await db.outbox.filter((entry) => open(entry.state) || entry.state === 'CONFLICT').count();
  if (remaining === 0) {
    db.close();
    await Dexie.delete(DATABASE);
  }
}
