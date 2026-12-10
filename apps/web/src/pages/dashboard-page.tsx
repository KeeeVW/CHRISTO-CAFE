import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Coffee, ReceiptText, ShoppingBasket, TrendingUp } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Card, EmptyState, KpiCard, PageTitle, Spinner } from '../components/ui';
import { t, tError } from '../lib/i18n';
import { api, ApiError } from '../lib/api';
import { isServerReachable } from '../lib/connectivity';
import {
  businessDayBounds,
  calendarMonthToday,
  dateInputToday,
  dateOnly,
  money,
  monthBounds,
  numberText,
  timeOnly,
} from '../lib/format';
import { localDb, type LocalSale, type LocalShift } from '../lib/offline-db';
import { businessQueryKeys } from '../lib/business-query-cache';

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
  offline?: boolean;
};

function topProducts(sales: LocalSale[]): PeriodMetrics['topProducts'] {
  const products = new Map<string, { productName: string; quantity: number; salesMinor: number }>();
  for (const sale of sales) {
    for (const line of sale.lines) {
      const product = products.get(line.productId) ?? {
        productName: line.productName,
        quantity: 0,
        salesMinor: 0,
      };
      product.quantity += line.quantity;
      product.salesMinor += line.lineTotalMinor;
      products.set(line.productId, product);
    }
  }
  return [...products.entries()]
    .map(([productId, product]) => ({ productId, ...product, quantity: String(product.quantity) }))
    .sort((left, right) => Number(right.quantity) - Number(left.quantity))
    .slice(0, 6);
}

function localMetrics(sales: LocalSale[]): PeriodMetrics {
  return {
    salesCount: sales.length,
    salesTotalMinor: sales.reduce((sum, sale) => sum + sale.totalMinor, 0),
    grossProfitMinor: null,
    topProducts: topProducts(sales),
  };
}

function withPendingRecords(
  metrics: PeriodMetrics,
  sales: LocalSale[],
): PeriodMetrics {
  if (!sales.length) return metrics;
  const products = new Map(metrics.topProducts.map((product) => [
    product.productId ?? product.productName,
    { ...product, quantity: Number(product.quantity) },
  ]));
  for (const sale of sales) {
    for (const line of sale.lines) {
      const key = line.productId || line.productName;
      const product = products.get(key) ?? {
        productId: line.productId,
        productName: line.productName,
        quantity: 0,
        salesMinor: 0,
      };
      product.quantity += line.quantity;
      product.salesMinor += line.lineTotalMinor;
      products.set(key, product);
    }
  }
  return {
    ...metrics,
    salesCount: metrics.salesCount + sales.length,
    salesTotalMinor: metrics.salesTotalMinor + sales.reduce((sum, sale) => sum + sale.totalMinor, 0),
    grossProfitMinor: sales.length ? null : metrics.grossProfitMinor,
    topProducts: [...products.values()]
      .map((product) => ({ ...product, quantity: String(product.quantity) }))
      .sort((left, right) => Number(right.quantity) - Number(left.quantity))
      .slice(0, 6),
  };
}

export function mergePendingOverview(
  overview: Overview,
  userId: string,
  role: string,
  allShifts: LocalShift[],
  allSales: LocalSale[],
): Overview {
  const isVisible = (recordUserId: string) => role === 'ADMIN' || recordUserId === userId;
  const visibleShifts = allShifts.filter((shift) =>
    isVisible(shift.userId) && shift.syncState !== 'SYNCED',
  );
  const pendingClose = overview.activeShift
    ? visibleShifts.find((shift) => shift.id === overview.activeShift?.id && shift.closedAt !== null)
    : undefined;
  const localActive = visibleShifts
    .filter((shift) => shift.closedAt === null)
    .sort((left, right) => right.openedAt.localeCompare(left.openedAt))[0];
  const activeShift = pendingClose ? null : overview.activeShift ?? (localActive
    ? {
        id: localActive.id,
        shiftName: localActive.displayName,
        shiftNumber: localActive.shiftNumber ?? 0,
        openedAt: localActive.openedAt,
        closedAt: localActive.closedAt,
        openedBy: localActive.userId,
      }
    : null);
  const pendingSales = allSales.filter((sale) =>
    isVisible(sale.userId) && sale.syncState !== 'SYNCED',
  );
  const pendingForRange = <T extends { occurredAt: string }>(
    records: T[],
    range: { from: string; to: string },
  ): T[] => records.filter((record) => record.occurredAt >= range.from && record.occurredAt < range.to);
  const noMetrics: PeriodMetrics = {
    salesCount: 0,
    salesTotalMinor: 0,
    grossProfitMinor: null,
    topProducts: [],
  };
  const currentSales = activeShift
    ? pendingSales.filter((sale) => sale.shiftId === activeShift.id)
    : [];
  const hasServerActiveShift = Boolean(
    activeShift && overview.activeShift?.id === activeShift.id,
  );
  const dayRange = businessDayBounds(overview.businessDate);
  const monthRange = monthBounds(`${overview.month ?? calendarMonthToday()}-01`);
  const businessDay = overview.businessDay
    ? withPendingRecords(
        overview.businessDay,
        pendingForRange(pendingSales, dayRange),
      )
    : undefined;
  const monthToDate = overview.monthToDate
    ? withPendingRecords(
        overview.monthToDate,
        pendingForRange(pendingSales, monthRange),
      )
    : undefined;

  return {
    ...overview,
    activeShift,
    currentShift: pendingClose
      ? noMetrics
      : withPendingRecords(
          hasServerActiveShift ? overview.currentShift : noMetrics,
          currentSales,
        ),
    ...(businessDay ? { businessDay } : {}),
    ...(monthToDate ? { monthToDate } : {}),
  };
}

async function loadOfflineOverview(
  userId: string,
  role: string,
): Promise<Overview> {
  const businessDate = dateInputToday();
  const month = calendarMonthToday();
  const [shifts, allSales] = await Promise.all([
    localDb.shifts.toArray(),
    localDb.sales.toArray(),
  ]);
  const visibleShifts = shifts.filter((shift) => role === 'ADMIN' || shift.userId === userId);
  const active = visibleShifts
    .filter((shift) => shift.closedAt === null)
    .sort((left, right) => right.openedAt.localeCompare(left.openedAt))[0];
  const visibleSales = allSales.filter((sale) => role === 'ADMIN' || sale.userId === userId);
  const dayRange = businessDayBounds(businessDate);
  const monthRange = monthBounds(month);
  const currentSales = active ? visibleSales.filter((sale) => sale.shiftId === active.id) : [];
  const within = (value: string, range: { from: string; to: string }) =>
    value >= range.from && value < range.to;

  const activeShift = active
    ? {
        id: active.id,
        shiftName: active.displayName,
        shiftNumber: active.shiftNumber ?? 0,
        openedAt: active.openedAt,
        closedAt: active.closedAt,
        openedBy: active.userId,
      }
    : null;
  return {
    businessDate,
    month,
    activeShift,
    currentShift: localMetrics(currentSales),
    ...(role === 'ADMIN'
      ? {
          businessDay: localMetrics(visibleSales.filter((sale) => within(sale.occurredAt, dayRange))),
          monthToDate: localMetrics(visibleSales.filter((sale) => within(sale.occurredAt, monthRange))),
        }
      : {}),
    offline: true,
  };
}

async function loadOverview(userId: string, role: string): Promise<Overview> {
  if (isServerReachable()) {
    try {
      const overview = await api<Overview>('/reports/overview');
      const [shifts, sales] = await Promise.all([
        localDb.shifts.toArray(),
        localDb.sales.toArray(),
      ]);
      return mergePendingOverview(overview, userId, role, shifts, sales);
    } catch (error) {
      if (error instanceof ApiError && error.status !== 0) throw error;
    }
  }
  return loadOfflineOverview(userId, role);
}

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
  const overview = useQuery({
    queryKey: [...businessQueryKeys.dashboard, user?.id, user?.role, businessDate, month],
    queryFn: () => loadOverview(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const data = overview.data;
  const metrics = data?.currentShift;
  const firstName = user?.displayName.split(' ')[0] ?? '';

  return (
    <div>
      <PageTitle
        eyebrow={dateOnly(new Date())}
        title={t(`${cairoGreeting(new Date())}, {name}`, { name: firstName })}
        description={t('Your shift at a glance. Sales are saved on this device first and sent to the server automatically.')}
        actions={(
          <Link to="/pos" className="inline-flex items-center gap-2 rounded-xl bg-cafe-ink px-4 py-2.5 text-sm font-semibold text-white hover:bg-cafe-leaf">
            <ShoppingBasket size={16} /> {t('Go to Point of Sale')}
          </Link>
        )}
      />
      {overview.isLoading && <Spinner label={t('Loading…')} />}
      {overview.error && <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{tError(overview.error instanceof Error ? overview.error.message : null)}</div>}
      {data?.offline && <p className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-900">{t('Showing figures saved on this device. They will update when the server responds.')}</p>}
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
            {data.activeShift && <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">{t('Active shift')}</span>}
          </Card>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <KpiCard label={t('Sales this shift')} value={money(metrics.salesTotalMinor)} icon={<TrendingUp size={16} />} />
            <KpiCard label={t('Orders this shift')} value={numberText(metrics.salesCount)} icon={<ReceiptText size={16} />} />
            <KpiCard label={t('Average order')} value={money(metrics.salesCount ? Math.round(metrics.salesTotalMinor / metrics.salesCount) : 0)} icon={<Coffee size={16} />} />
          </div>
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
    </div>
  );
}
