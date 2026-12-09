import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { liveQuery } from 'dexie';
import { api, ApiError } from '../lib/api';
import { isServerReachable, subscribeServerReachable } from '../lib/connectivity';
import {
  businessChangesForSyncEvent,
  refreshBusinessData,
  subscribeToBusinessDataChanges,
  type BusinessDataChange,
} from '../lib/business-query-cache';
import { localDb, type OutboxEntry } from '../lib/offline-db';
import { useAuth } from '../auth/auth-context';

type SyncContextValue = {
  pendingCount: number;
  syncing: boolean;
  syncMessage: string | null;
  flush: () => Promise<void>;
  retryConflicts: () => Promise<void>;
};

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const activeFlush = useRef(false);

  useEffect(
    () => subscribeToBusinessDataChanges(queryClient),
    [queryClient],
  );

  const updateCount = useCallback(async () => {
    if (!user) {
      setPendingCount(0);
      return;
    }
    const count = await localDb.outbox
      .where('userId')
      .equals(user.id)
      .filter((entry) => entry.state !== 'SYNCED')
      .count();
    setPendingCount(count);
  }, [user]);

  useEffect(() => {
    if (!user) {
      setPendingCount(0);
      return;
    }
    const subscription = liveQuery(() =>
      localDb.outbox
        .where('userId')
        .equals(user.id)
        .filter((entry) => entry.state !== 'SYNCED')
        .count(),
    ).subscribe({
      next: setPendingCount,
      error: (error: unknown) => console.error('Could not monitor pending local records', error),
    });
    return () => subscription.unsubscribe();
  }, [user]);

  const flush = useCallback(async () => {
    if (!user || !isServerReachable() || activeFlush.current) return;
    activeFlush.current = true;
    setSyncing(true);
    setSyncMessage(null);
    const changedData = new Set<BusinessDataChange>();
    try {
      const entries = await localDb.outbox
        .where('userId')
        .equals(user.id)
        .filter((entry) =>
          (entry.state === 'PENDING' || entry.state === 'SYNCING')
          && (user.role === 'CASHIER' || entry.event.type === 'RETURN'),
        )
        .sortBy('createdAt');
      for (const entry of entries) {
        await localDb.outbox.update(entry.eventId, { state: 'SYNCING', attempts: entry.attempts + 1 });
        try {
          const response = await api<{
            results: Array<{
              eventId: string;
              status: 'SYNCED' | 'CONFLICT';
              message?: string;
              receiptNumber?: number;
            }>;
          }>('/sync', {
            method: 'POST',
            body: JSON.stringify({ events: [entry.event] }),
          });
          const result = response.results.find((item) => item.eventId === entry.eventId);
          if (!result) throw new Error('The server did not return a result for the pending event');
          const state = result.status;
          await setEventState(entry, state, result.message, result.receiptNumber);
          changedData.add(businessChangesForSyncEvent(entry.event.type));
          if (state === 'CONFLICT') {
            setSyncMessage(result.message ?? 'A record needs review before it can synchronize.');
          }
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            await localDb.outbox.update(entry.eventId, { state: 'PENDING' });
            setSyncMessage('Sign in online with the account that created these saved records.');
            break;
          }
          if (error instanceof ApiError && error.status === 403) {
            await localDb.outbox.update(entry.eventId, {
              state: 'PENDING',
              message: 'This record belongs to a different cashier account.',
            });
            setSyncMessage('Sign in as the account that recorded the pending work before synchronizing.');
            break;
          }
          await localDb.outbox.update(entry.eventId, {
            state: 'PENDING',
            message: error instanceof Error ? error.message : 'Synchronization failed',
          });
          setSyncMessage(error instanceof ApiError && error.status > 0
            ? `Synchronization failed: ${error.message}`
            : 'Connection interrupted. Saved records will retry automatically.');
          break;
        }
      }
    } finally {
      activeFlush.current = false;
      setSyncing(false);
      await updateCount();
      if (changedData.size) {
        await refreshBusinessData(queryClient, [...changedData]);
      }
    }
  }, [queryClient, updateCount, user]);

  useEffect(() => {
    void localDb.outbox
      .where('state')
      .equals('SYNCING')
      .modify({ state: 'PENDING' });
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onWorkerMessage = (event: MessageEvent<{ type?: string; changes?: BusinessDataChange[] }>) => {
      if (event.data?.type === 'OUTBOX_CHANGED') {
        void updateCount();
        const changes = event.data.changes;
        if (changes?.length) void refreshBusinessData(queryClient, changes, { broadcast: false });
      }
      if (event.data?.type === 'SYNC_IDENTITY_REQUIRED') {
        setSyncMessage('Sign in as the cashier who recorded the pending work before synchronizing.');
        void updateCount();
      }
    };
    navigator.serviceWorker.addEventListener('message', onWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onWorkerMessage);
  }, [queryClient, updateCount]);

  useEffect(() => {
    void updateCount();
    // Synchronize as soon as the local server answers again.
    const unsubscribe = subscribeServerReachable((reachable) => {
      if (reachable) void flush();
    });
    const interval = window.setInterval(() => void flush(), 30_000);
    void flush();
    return () => {
      unsubscribe();
      window.clearInterval(interval);
    };
  }, [flush, updateCount]);

  const retryConflicts = useCallback(async () => {
    if (!user) return;
    await localDb.outbox
      .where('userId')
      .equals(user.id)
      .filter((entry) => entry.state === 'CONFLICT')
      .modify({ state: 'PENDING', message: undefined });
    await updateCount();
    await flush();
  }, [flush, updateCount, user]);

  const value = useMemo(
    () => ({ pendingCount, syncing, syncMessage, flush, retryConflicts }),
    [pendingCount, syncing, syncMessage, flush, retryConflicts],
  );
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

async function setEventState(
  entry: OutboxEntry,
  state: 'SYNCED' | 'CONFLICT',
  message?: string,
  receiptNumber?: number,
): Promise<void> {
  await localDb.transaction('rw', localDb.outbox, localDb.sales, localDb.returns, localDb.shifts, async () => {
    await localDb.outbox.update(entry.eventId, { state, message });
    if (entry.event.type === 'SALE') {
      await localDb.sales.update(entry.event.payload.id, {
        syncState: state,
        paymentMethod: entry.event.payload.paymentMethod ?? null,
        customerName: entry.event.payload.customerName ?? null,
        ...(receiptNumber === undefined ? {} : { receiptNumber }),
      });
    } else if (entry.event.type === 'RETURN') {
      await localDb.returns.update(entry.event.payload.id, { syncState: state });
    } else {
      await localDb.shifts.update(entry.event.payload.id, { syncState: state });
    }
  });
}

export function useSync(): SyncContextValue {
  const context = useContext(SyncContext);
  if (!context) throw new Error('useSync must be used within SyncProvider');
  return context;
}
