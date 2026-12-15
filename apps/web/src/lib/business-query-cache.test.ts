import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  businessChangesForSyncEvent,
  businessQueryKeys,
  refreshBusinessData,
  subscribeToBusinessDataChanges,
} from './business-query-cache';

class TestBroadcastChannel {
  static channels: TestBroadcastChannel[] = [];
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(readonly name: string) {
    TestBroadcastChannel.channels.push(this);
  }

  addEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.delete(listener);
  }

  postMessage(data: unknown): void {
    for (const channel of TestBroadcastChannel.channels) {
      if (channel.name === this.name && channel !== this) {
        for (const listener of channel.listeners) listener({ data } as MessageEvent);
      }
    }
  }

  close(): void {
    this.listeners.clear();
  }

  static publishFromOtherTab(name: string, data: unknown): void {
    for (const channel of TestBroadcastChannel.channels) {
      if (channel.name === name) {
        for (const listener of channel.listeners) listener({ data } as MessageEvent);
      }
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  TestBroadcastChannel.channels = [];
});

describe('business query invalidation', () => {
  it('invalidates every data family affected by completing a sale, not historical filters selectively', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const client = new QueryClient();
    const keys = [
      businessQueryKeys.dashboard,
      businessQueryKeys.sales,
      businessQueryKeys.salesHistoryShifts,
      businessQueryKeys.shifts,
      businessQueryKeys.salesReport,
      businessQueryKeys.shiftReport,
      businessQueryKeys.catalog,
      businessQueryKeys.inventory,
      businessQueryKeys.movements,
      ['unrelated'],
    ] as const;
    for (const key of keys) client.setQueryData(key, 'cached');

    await refreshBusinessData(client, 'sale');

    for (const key of keys.slice(0, -1)) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(client.getQueryState(['unrelated'])?.isInvalidated).toBe(false);
    client.clear();
  });

  it('refreshes expense lists, analytics, and shift finance after an expense change', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const client = new QueryClient();
    const keys = [
      businessQueryKeys.expenses,
      businessQueryKeys.analytics,
      businessQueryKeys.shifts,
      businessQueryKeys.shiftSummary,
      businessQueryKeys.inventory,
    ] as const;
    for (const key of keys) client.setQueryData(key, 'cached');

    await refreshBusinessData(client, 'expense');

    for (const key of keys.slice(0, -1)) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(client.getQueryState(businessQueryKeys.inventory)?.isInvalidated).toBe(false);
    client.clear();
  });

  it('refreshes inventory, stock movements, products, and purchasing after a purchase', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const client = new QueryClient();
    const keys = [
      businessQueryKeys.dashboard,
      businessQueryKeys.inventory,
      businessQueryKeys.purchases,
      businessQueryKeys.movements,
      businessQueryKeys.products,
      businessQueryKeys.catalog,
      businessQueryKeys.users,
    ] as const;
    for (const key of keys) client.setQueryData(key, 'cached');

    await refreshBusinessData(client, 'purchase');

    for (const key of keys.slice(0, -1)) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(client.getQueryState(businessQueryKeys.users)?.isInvalidated).toBe(false);
    client.clear();
  });

  it('maps recorded events to the same refresh rules as the screens that make them', () => {
    expect(businessChangesForSyncEvent('SALE')).toEqual(['sale', 'heldOrder']);
    expect(businessChangesForSyncEvent('RETURN')).toEqual(['sale', 'heldOrder']);
    expect(businessChangesForSyncEvent('SHIFT_OPEN')).toEqual(['shift']);
    expect(businessChangesForSyncEvent('SHIFT_CLOSE')).toEqual(['shift']);
  });

  it('invalidates the matching live cache when another browser tab announces a sale', async () => {
    vi.stubGlobal('BroadcastChannel', TestBroadcastChannel);
    const client = new QueryClient();
    client.setQueryData(businessQueryKeys.dashboard, 'cached');
    const unsubscribe = subscribeToBusinessDataChanges(client);

    TestBroadcastChannel.publishFromOtherTab('christo-cafe-business-data', {
      source: 'other-tab',
      changes: ['sale'],
    });
    await Promise.resolve();

    expect(client.getQueryState(businessQueryKeys.dashboard)?.isInvalidated).toBe(true);
    unsubscribe();
    client.clear();
  });
});
