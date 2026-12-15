import { useQuery } from '@tanstack/react-query';
import { PackageX } from 'lucide-react';
import { api } from '../lib/api';
import { businessQueryKeys } from '../lib/business-query-cache';
import { numberText } from '../lib/format';
import { t, tError } from '../lib/i18n';
import type { LowStockItem } from '../lib/records';
import { Badge, Card } from './ui';

/** Stock items that ran out or reached their reorder level, with what is left. */
export function LowStockCard({ limit }: { limit?: number }) {
  const query = useQuery({
    queryKey: businessQueryKeys.lowStock,
    queryFn: () => api<LowStockItem[]>('/inventory/low-stock'),
    refetchInterval: 60_000,
  });
  const items = query.data ?? [];
  if (query.isLoading || (!items.length && !query.error)) return null;
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <Card className="border-amber-200 p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-display text-base font-semibold">
          <PackageX size={17} className="text-amber-700" />
          {t('Running low')}
        </h3>
        <Badge tone="warning">{numberText(items.length)}</Badge>
      </div>
      {query.error && <p className="text-xs text-red-800">{tError(query.error instanceof Error ? query.error.message : null)}</p>}
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((item) => {
          const quantity = Number(item.quantityOnHand);
          return (
            <li key={item.id} className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 ${item.status === 'OUT' ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-950'}`}>
              <div className="min-w-0">
                <bdi className="block truncate text-sm font-semibold">{item.name}</bdi>
                <span className="text-[11px] opacity-80">
                  {item.status === 'OUT' ? t('Finished') : t('Reorder at {quantity} {unit}', { quantity: numberText(Number(item.reorderThreshold), 3), unit: item.unit })}
                </span>
              </div>
              <span className="whitespace-nowrap text-sm font-bold">{numberText(Math.max(0, quantity), 3)} <bdi className="text-[11px] font-semibold">{item.unit}</bdi></span>
            </li>
          );
        })}
      </ul>
      {limit && items.length > limit && <p className="mt-2 text-[11px] text-cafe-muted">{t('And {count} more items.', { count: numberText(items.length - limit) })}</p>}
    </Card>
  );
}
