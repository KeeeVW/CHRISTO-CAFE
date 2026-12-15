import type { QueryClient, QueryKey } from '@tanstack/react-query';

export const businessQueryKeys = {
  catalog: ['catalog'] as const,
  currentShift: ['current-shift'] as const,
  dashboard: ['dashboard-overview'] as const,
  sales: ['sales'] as const,
  salesHistoryShifts: ['sales-history-shifts'] as const,
  salesHistory: ['sales-history'] as const,
  heldOrders: ['held-orders'] as const,
  lowStock: ['low-stock'] as const,
  settings: ['settings'] as const,
  shiftSummary: ['shift-summary'] as const,
  analytics: ['analytics'] as const,
  expenses: ['expenses'] as const,
  shifts: ['shifts'] as const,
  salesReport: ['sales-report'] as const,
  shiftReport: ['shift-report'] as const,
  products: ['admin-products'] as const,
  categories: ['admin-categories'] as const,
  inventory: ['admin-inventory'] as const,
  purchases: ['admin-purchases'] as const,
  movements: ['admin-movements'] as const,
  suppliers: ['admin-suppliers'] as const,
  users: ['admin-users'] as const,
  audit: ['admin-audit'] as const,
} as const;

export type BusinessDataChange =
  | 'sale'
  | 'heldOrder'
  | 'settings'
  | 'expense'
  | 'shift'
  | 'product'
  | 'category'
  | 'inventory'
  | 'purchase'
  | 'supplier'
  | 'user'
  | 'reset';

export function businessChangesForSyncEvent(type: 'SALE' | 'RETURN' | 'SHIFT_OPEN' | 'SHIFT_CLOSE'): BusinessDataChange[] {
  // RETURN is a legacy event type: the server now rejects it, so it changes the same views as a sale attempt.
  if (type === 'SALE' || type === 'RETURN') return ['sale', 'heldOrder'];
  return ['shift'];
}

const queryKeysByChange: Record<BusinessDataChange, readonly QueryKey[]> = {
  sale: [
    businessQueryKeys.dashboard,
    businessQueryKeys.sales,
    businessQueryKeys.salesHistoryShifts,
    businessQueryKeys.shifts,
    businessQueryKeys.salesReport,
    businessQueryKeys.shiftReport,
    businessQueryKeys.catalog,
    businessQueryKeys.inventory,
    businessQueryKeys.movements,
    businessQueryKeys.salesHistory,
    businessQueryKeys.shiftSummary,
    businessQueryKeys.analytics,
    businessQueryKeys.lowStock,
  ],
  heldOrder: [
    businessQueryKeys.heldOrders,
    businessQueryKeys.shiftSummary,
  ],
  settings: [
    businessQueryKeys.settings,
  ],
  expense: [
    businessQueryKeys.expenses,
    businessQueryKeys.analytics,
    businessQueryKeys.shifts,
    businessQueryKeys.shiftSummary,
    businessQueryKeys.shiftReport,
  ],
  shift: [
    businessQueryKeys.currentShift,
    businessQueryKeys.dashboard,
    businessQueryKeys.shifts,
    businessQueryKeys.salesHistoryShifts,
    businessQueryKeys.sales,
    businessQueryKeys.shiftReport,
    businessQueryKeys.shiftSummary,
    businessQueryKeys.analytics,
    businessQueryKeys.heldOrders,
  ],
  product: [
    businessQueryKeys.products,
    businessQueryKeys.catalog,
    businessQueryKeys.inventory,
  ],
  category: [
    businessQueryKeys.categories,
    businessQueryKeys.products,
    businessQueryKeys.catalog,
  ],
  inventory: [
    businessQueryKeys.lowStock,
    businessQueryKeys.dashboard,
    businessQueryKeys.inventory,
    businessQueryKeys.movements,
    businessQueryKeys.products,
    businessQueryKeys.catalog,
  ],
  purchase: [
    businessQueryKeys.lowStock,
    businessQueryKeys.dashboard,
    businessQueryKeys.inventory,
    businessQueryKeys.purchases,
    businessQueryKeys.movements,
    businessQueryKeys.products,
    businessQueryKeys.catalog,
    businessQueryKeys.analytics,
    businessQueryKeys.shiftSummary,
  ],
  supplier: [
    businessQueryKeys.suppliers,
    businessQueryKeys.purchases,
  ],
  user: [
    businessQueryKeys.users,
    businessQueryKeys.audit,
    businessQueryKeys.shifts,
    businessQueryKeys.salesHistoryShifts,
  ],
  reset: [
    businessQueryKeys.dashboard,
    businessQueryKeys.salesHistory,
    businessQueryKeys.analytics,
    businessQueryKeys.expenses,
    businessQueryKeys.shiftSummary,
    businessQueryKeys.sales,
    businessQueryKeys.shifts,
    businessQueryKeys.salesReport,
    businessQueryKeys.shiftReport,
    businessQueryKeys.inventory,
    businessQueryKeys.movements,
    businessQueryKeys.purchases,
    businessQueryKeys.audit,
    businessQueryKeys.heldOrders,
    businessQueryKeys.lowStock,
  ],
};

type CrossTabMessage = {
  source: string;
  changes: BusinessDataChange[];
};

const sourceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const channelName = 'christo-cafe-business-data';
const storageKey = 'christo-cafe-business-data-change';
let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  channel ??= new BroadcastChannel(channelName);
  return channel;
}

function uniqueKeys(changes: readonly BusinessDataChange[]): QueryKey[] {
  const keys = new Map<string, QueryKey>();
  for (const change of changes) {
    for (const key of queryKeysByChange[change]) keys.set(JSON.stringify(key), key);
  }
  return [...keys.values()];
}

async function invalidateChanges(
  queryClient: QueryClient,
  changes: readonly BusinessDataChange[],
): Promise<void> {
  await Promise.all(uniqueKeys(changes).map((queryKey) =>
    queryClient.invalidateQueries({ queryKey, refetchType: 'active' }),
  ));
}

function publishChanges(changes: readonly BusinessDataChange[]): void {
  const message: CrossTabMessage = { source: sourceId, changes: [...new Set(changes)] };
  const activeChannel = getChannel();
  if (activeChannel) {
    activeChannel.postMessage(message);
  } else if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({
        ...message,
        sentAt: `${Date.now()}-${Math.random()}`,
      }));
    } catch (error) {
      console.warn('Could not notify other CHRISTO CAFE tabs about saved business data.', error);
    }
  }
}

export async function refreshBusinessData(
  queryClient: QueryClient,
  changes: BusinessDataChange | readonly BusinessDataChange[],
  options: { broadcast?: boolean } = {},
): Promise<void> {
  const list = typeof changes === 'string' ? [changes] : [...new Set(changes)];
  if (!list.length) return;
  if (options.broadcast !== false) publishChanges(list);
  await invalidateChanges(queryClient, list);
}

export function subscribeToBusinessDataChanges(queryClient: QueryClient): () => void {
  const activeChannel = getChannel();
  const receive = (data: unknown) => {
    if (!data || typeof data !== 'object') return;
    const message = data as Partial<CrossTabMessage>;
    if (message.source === sourceId || !Array.isArray(message.changes)) return;
    const changes = message.changes.filter((change): change is BusinessDataChange =>
      typeof change === 'string' && Object.hasOwn(queryKeysByChange, change),
    );
    if (changes.length) void invalidateChanges(queryClient, changes);
  };
  const onMessage = (event: MessageEvent<CrossTabMessage>) => receive(event.data);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey || !event.newValue) return;
    try {
      receive(JSON.parse(event.newValue));
    } catch (error) {
      console.warn('Could not read a business-data update from another CHRISTO CAFE tab.', error);
    }
  };

  activeChannel?.addEventListener('message', onMessage);
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    activeChannel?.removeEventListener('message', onMessage);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}
