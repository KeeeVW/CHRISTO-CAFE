import { Link } from 'react-router-dom';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Coffee, ReceiptText, ShoppingBasket, TrendingUp, Wallet } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Button, Card, EmptyState, KpiCard, PageTitle, Spinner } from '../components/ui';
import { CashierExpenseDialog, DrawerReconciliation } from '../components/pos-dialogs';
import { LowStockCard } from '../components/low-stock-card';
import { t, tError } from '../lib/i18n';
import { api } from '../lib/api';
import type { ShiftSummary } from '../lib/analytics';
import { calendarMonthToday, dateInputToday, dateOnly, money, numberText, timeOnly } from '../lib/format';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';

type PeriodMetrics = {
  salesCount: number;
  salesTotalMinor: number;
  grossProfitMinor?: number | null;
  salesWithMissingCost?: number;
  topProducts: Array<{
    productId: string | null;
    productName: string;
    quantity: string;
    salesMinor: number;
  }>;
};

export type Overview = {
  businessDate: string;
  month?: string;
  activeShift: {
    id: string;
    shiftName: string;
    shiftNumber: number;
    openedAt: string;
    closedAt: string | null;
    openedBy: string;
  } | null;
  currentShift: PeriodMetrics;
  businessDay?: PeriodMetrics;
  monthToDate?: PeriodMetrics;
};

export function cairoGreeting(now: Date): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Cairo' }).format(now));
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Cashier (Morning / Night shift) home page — Egyptian Arabic, right-to-left.
 * Administrators see the analytics overview (overview-page.tsx) instead.
 */
export function DashboardPage() {
  const { user } = useAuth();
  const businessDate = dateInputToday();
  const month = calendarMonthToday();
  const queryClient = useQueryClient();
  const [expenseOpen, setExpenseOpen] = useState(false);
  const overview = useQuery({
    queryKey: [...businessQueryKeys.dashboard, user?.id, user?.role, businessDate, month],
    queryFn: () => api<Overview>('/reports/overview'),
    enabled: Boolean(user),
  });
  const data = overview.data;
  const ownShift = Boolean(data?.activeShift && data.activeShift.openedBy === user?.id && !data.activeShift.closedAt);
  const drawer = useQuery({
    queryKey: [...businessQueryKeys.shiftSummary, 'current-dashboard'],
    queryFn: () => api<ShiftSummary>('/shifts/current/summary'),
    enabled: ownShift,
  });
  const metrics = data?.currentShift;
  const firstName = user?.displayName.split(' ')[0] ?? '';

  return (
    <div>
      <PageTitle
        eyebrow={dateOnly(new Date())}
        title={t(`${cairoGreeting(new Date())}, {name}`, { name: firstName })}
        description={t('Your shift at a glance. Every sale is saved directly to the accounts.')}
        actions={(
          <Link to="/pos" className="inline-flex items-center gap-2 rounded-xl bg-cafe-ink px-4 py-2.5 text-sm font-semibold text-white hover:bg-cafe-leaf">
            <ShoppingBasket size={16} /> {t('Go to Point of Sale')}
          </Link>
        )}
      />
      {overview.isLoading && <Spinner label={t('Loading…')} />}
      {overview.error && <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{tError(overview.error instanceof Error ? overview.error.message : null)}</div>}
      {data && metrics && (
        <div className="space-y-5">
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <h2 className="font-display text-lg font-semibold">{t('Current Shift')}</h2>
              <p className="mt-0.5 text-xs text-cafe-muted">
                {data.activeShift
                  ? <>{data.activeShift.shiftNumber ? `${t('Shift #{number}', { number: data.activeShift.shiftNumber })} · ` : ''}{t('Opened at {time}', { time: timeOnly(data.activeShift.openedAt) })}</>
                  : t('Open a shift from the Point of Sale to start selling.')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {ownShift && <Button variant="secondary" size="sm" onClick={() => setExpenseOpen(true)}><Wallet size={15} /> {t('Drawer expense')}</Button>}
              {data.activeShift && <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">{t('Active shift')}</span>}
            </div>
          </Card>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <KpiCard label={t('Sales this shift')} value={money(metrics.salesTotalMinor)} icon={<TrendingUp size={16} />} />
            <KpiCard label={t('Orders this shift')} value={numberText(metrics.salesCount)} icon={<ReceiptText size={16} />} />
            <KpiCard label={t('Average order')} value={money(metrics.salesCount ? Math.round(metrics.salesTotalMinor / metrics.salesCount) : 0)} icon={<Coffee size={16} />} />
          </div>
          {ownShift && drawer.data?.cash && (
            <Card className="p-5">
              <h3 className="mb-3 font-display text-base font-semibold">{t('Drawer check')}</h3>
              <DrawerReconciliation cash={drawer.data.cash} />
              {Boolean(drawer.data.openBills) && (
                <p className="mt-3 text-xs font-semibold text-amber-800">{t('{count} open bills are waiting for payment.', { count: numberText(drawer.data.openBills ?? 0) })}</p>
              )}
            </Card>
          )}
          <LowStockCard />
          <Card className="p-5">
            <h3 className="mb-3 font-display text-base font-semibold">{t('Top items this shift')}</h3>
            {metrics.topProducts.length ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {metrics.topProducts.map((product, index) => (
                  <div key={product.productId ?? product.productName} className="flex items-center gap-3 rounded-xl bg-cafe-cream/60 p-3">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white text-xs font-bold text-cafe-leaf">{numberText(index + 1)}</span>
                    <div className="min-w-0 flex-1">
                      <bdi className="block break-words text-sm font-semibold">{product.productName}</bdi>
                      <div className="mt-1 text-[11px] text-cafe-muted">{numberText(Number(product.quantity))} {t('sold')}</div>
                    </div>
                    <span className="text-xs font-bold">{money(product.salesMinor)}</span>
                  </div>
                ))}
              </div>
            ) : <EmptyState title={t('No sales yet in this shift.')} detail={t('Tap a product to add it to the order.')} />}
          </Card>
        </div>
      )}
      {expenseOpen && (
        <CashierExpenseDialog
          onClose={() => setExpenseOpen(false)}
          onSaved={() => { setExpenseOpen(false); void refreshBusinessData(queryClient, 'expense'); }}
        />
      )}
    </div>
  );
}
