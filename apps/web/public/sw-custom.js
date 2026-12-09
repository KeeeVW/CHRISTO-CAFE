const DATABASE = 'christo-cafe-local';
const SYNC_TAG = 'christo-cafe-outbox';

self.addEventListener('sync', (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(syncOutbox());
});

async function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const create = (name, keyPath, indexes) => {
        if (db.objectStoreNames.contains(name)) return;
        const store = db.createObjectStore(name, { keyPath });
        for (const [index, path] of indexes) store.createIndex(index, path);
      };
      create('offlineUsers', 'id', [['username', 'username']]);
      create('catalog', 'id', [['name', 'name']]);
      create('sales', 'id', [['occurredAt', 'occurredAt'], ['shiftId', 'shiftId'], ['userId', 'userId'], ['syncState', 'syncState']]);
      create('returns', 'id', [['occurredAt', 'occurredAt'], ['userId', 'userId'], ['syncState', 'syncState']]);
      create('shifts', 'id', [['userId', 'userId'], ['openedAt', 'openedAt'], ['closedAt', 'closedAt'], ['syncState', 'syncState']]);
      create('outbox', 'eventId', [['userId', 'userId'], ['state', 'state'], ['createdAt', 'createdAt']]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function updateRecords(db, stores, update) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    update(Object.fromEntries(stores.map((name) => [name, tx.objectStore(name)])));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function syncOutbox() {
  const db = await openDatabase();
  const changes = new Set();
  try {
    const entries = await new Promise((resolve, reject) => {
      const request = db.transaction('outbox', 'readonly').objectStore('outbox').getAll();
      request.onsuccess = () => resolve(request.result
        .filter((entry) => entry.state === 'PENDING' || entry.state === 'SYNCING')
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      request.onerror = () => reject(request.error);
    });
    for (const entry of entries) {
      const recordStore = entry.event.type === 'SALE' ? 'sales'
        : entry.event.type === 'RETURN' ? 'returns' : 'shifts';
      const attempt = entry.attempts + 1;
      await updateRecords(db, ['outbox'], ({ outbox }) => {
        outbox.put({ ...entry, state: 'SYNCING', attempts: attempt });
      });
      let response;
      try {
        response = await fetch('/api/sync', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: [entry.event] }),
        });
      } catch (error) {
        await updateRecords(db, ['outbox'], ({ outbox }) => {
          outbox.put({ ...entry, state: 'PENDING', attempts: attempt, message: 'Network unavailable' });
        });
        throw error;
      }
      if (response.status === 401 || response.status === 403) {
        await updateRecords(db, ['outbox'], ({ outbox }) => {
          outbox.put({ ...entry, state: 'PENDING', message: 'Sign in as the account that recorded this event.' });
        });
        await notifyClients('SYNC_IDENTITY_REQUIRED');
        continue;
      }
      if (response.status >= 500 || response.status === 429) {
        await updateRecords(db, ['outbox'], ({ outbox }) => {
          outbox.put({ ...entry, state: 'PENDING', attempts: attempt, message: 'Server temporarily unavailable' });
        });
        throw new Error(`Sync request failed with status ${response.status}`);
      }
      if (!response.ok) {
        await updateRecords(db, ['outbox'], ({ outbox }) => {
          outbox.put({ ...entry, state: 'PENDING', message: `Sync rejected (${response.status})` });
        });
        await notifyClients('OUTBOX_CHANGED');
        continue;
      }
      const payload = await response.json();
      const result = payload.results?.find((item) => item.eventId === entry.eventId);
      if (!result || (result.status !== 'SYNCED' && result.status !== 'CONFLICT')) {
        await updateRecords(db, ['outbox'], ({ outbox }) => {
          outbox.put({ ...entry, state: 'PENDING', message: 'Server response did not include this event.' });
        });
        throw new Error('The server did not return a result for a queued event');
      }
      await updateRecords(db, ['outbox', recordStore], (stores) => {
        stores.outbox.put({ ...entry, state: result.status, message: result.message, attempts: attempt });
        const request = stores[recordStore].get(entry.event.payload.id);
        request.onsuccess = () => {
          if (request.result) {
            stores[recordStore].put({
              ...request.result,
              syncState: result.status,
              ...(recordStore === 'sales' && result.receiptNumber
                ? { receiptNumber: result.receiptNumber }
                : {}),
            });
          }
        };
      });
      changes.add(entry.event.type === 'SALE' ? 'sale'
        : entry.event.type === 'RETURN' ? 'return' : 'shift');
    }
    await notifyClients('OUTBOX_CHANGED', { changes: [...changes] });
  } finally {
    db.close();
  }
}

async function notifyClients(type, details = {}) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) client.postMessage({ type, ...details });
}
