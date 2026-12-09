import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, PackageCheck, ReceiptText, RotateCcw } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Card, EmptyState, PageTitle } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { isServerReachable } from '../lib/connectivity';
import {
  businessDayBounds,
  calendarMonthToday,
  dateInputToday,
  dateOnly,
  money,
  monthBounds,
} from '../lib/format';
import { localDb, type LocalReturn, type LocalSale, type LocalShift } from '../lib/offline-db';
import { businessQueryKeys } from '../lib/business-query-cache';

type PeriodMetrics = {
  salesCount: number;
  salesTotalMinor: number;
  returnsCount: number;
  returnTotalMinor: number;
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

function localMetrics(sales: LocalSale[], returns: LocalReturn[]): PeriodMetrics {
  return {
    salesCount: sales.length,
    salesTotalMinor: sales.reduce((sum, sale) => sum + sale.totalMinor, 0),
    returnsCount: returns.length,
    returnTotalMinor: returns.reduce((sum, item) => sum + item.amountMinor, 0),
    grossProfitMinor: null,
    topProducts: topProducts(sales),
  };
}

function withPendingRecords(
  metrics: PeriodMetrics,
  sales: LocalSale[],
  returns: LocalReturn[],
): PeriodMetrics {
  if (!sales.length && !returns.length) return metrics;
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
    returnsCount: metrics.returnsCount + returns.length,
    returnTotalMinor: metrics.returnTotalMinor + returns.reduce((sum, item) => sum + item.amountMinor, 0),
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
  allReturns: LocalReturn[],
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
  const pendingReturns = allReturns.filter((item) =>
    isVisible(item.userId) && item.syncState !== 'SYNCED',
  );
  const pendingForRange = <T extends { occurredAt: string }>(
    records: T[],
    range: { from: string; to: string },
  ): T[] => records.filter((record) => record.occurredAt >= range.from && record.occurredAt < range.to);
  const noMetrics: PeriodMetrics = {
    salesCount: 0,
    salesTotalMinor: 0,
    returnsCount: 0,
    returnTotalMinor: 0,
    grossProfitMinor: null,
    topProducts: [],
  };
  const currentSales = activeShift
    ? pendingSales.filter((sale) => sale.shiftId === activeShift.id)
    : [];
  const currentReturns = activeShift
    ? pendingReturns.filter((item) => item.shiftId === activeShift.id)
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
        pendingForRange(pendingReturns, dayRange),
      )
    : undefined;
  const monthToDate = overview.monthToDate
    ? withPendingRecords(
        overview.monthToDate,
        pendingForRange(pendingSales, monthRange),
        pendingForRange(pendingReturns, monthRange),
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
          currentReturns,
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
  const [shifts, allSales, allReturns] = await Promise.all([
    localDb.shifts.toArray(),
    localDb.sales.toArray(),
    localDb.returns.toArray(),
  ]);
  const visibleShifts = shifts.filter((shift) => role === 'ADMIN' || shift.userId === userId);
  const active = visibleShifts
    .filter((shift) => shift.closedAt === null)
    .sort((left, right) => right.openedAt.localeCompare(left.openedAt))[0];
  const visibleSales = allSales.filter((sale) => role === 'ADMIN' || sale.userId === userId);
  const visibleReturns = allReturns.filter((item) => role === 'ADMIN' || item.userId === userId);
  const dayRange = businessDayBounds(businessDate);
  const monthRange = monthBounds(month);
  const currentSales = active ? visibleSales.filter((sale) => sale.shiftId === active.id) : [];
  const currentReturns = active ? visibleReturns.filter((item) => item.shiftId === active.id) : [];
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
    currentShift: localMetrics(currentSales, currentReturns),
    ...(role === 'ADMIN'
      ? {
          businessDay: localMetrics(
            visibleSales.filter((sale) => within(sale.occurredAt, dayRange)),
            visibleReturns.filter((item) => within(item.occurredAt, dayRange)),
          ),
          monthToDate: localMetrics(
            visibleSales.filter((sale) => within(sale.occurredAt, monthRange)),
            visibleReturns.filter((item) => within(item.occurredAt, monthRange)),
          ),
        }
      : {}),
    offline: true,
  };
}

async function loadOverview(userId: string, role: string): Promise<Overview> {
  if (isServerReachable()) {
    try {
      const overview = await api<Overview>('/reports/overview');
      const [shifts, sales, returns] = await Promise.all([
        localDb.shifts.toArray(),
        localDb.sales.toArray(),
        localDb.returns.toArray(),
      ]);
      return mergePendingOverview(overview, userId, role, shifts, sales, returns);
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

  return (
    <div>
      <PageTitle
        eyebrow="Business overview"
        title={`${cairoGreeting(new Date())}, ${user?.displayName.split(' ')[0] ?? ''}`}
        description={`Business date: ${dateOnly(businessDate)} · Africa/Cairo`}
        actions={data?.offline ? <span className="rounded-xl bg-white px-3 py-2 text-xs text-cafe-muted">Offline records</span> : undefined}
      />
      {overview.isLoading && <p className="py-8 text-sm text-cafe-muted">Loading period totals…</p>}
      {overview.error && <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{overview.error instanceof Error ? overview.error.message : 'Could not load overview totals'}</div>}
      {data && (
        <div className="space-y-6">
          <PeriodSection
            title="Current shift"
            description={data.activeShift
              ? 'Totals for the active shift'
              : 'No active shift · current totals are zero'}
            metrics={data.currentShift}
            showProfit={user?.role === 'ADMIN'}
          />
          {user?.role === 'ADMIN' && data.businessDay && (
            <PeriodSection
              title="Current business day"
              description={`${dateOnly(businessDayBounds(data.businessDate).from)} · 08:00 to 08:00 Cairo time`}
              metrics={data.businessDay}
              showProfit
            />
          )}
          {user?.role === 'ADMIN' && data.monthToDate && (
            <PeriodSection
              title="Current month"
              description={`${data.month} · Africa/Cairo calendar month`}
              metrics={data.monthToDate}
              showProfit
            />
          )}
        </div>
      )}
    </div>
  );
}

function PeriodSection({
  title,
  description,
  metrics,
  showProfit,
}: {
  title: string;
  description: string;
  metrics: PeriodMetrics;
  showProfit: boolean;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-3">
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        <p className="mt-1 text-xs text-cafe-muted">{description}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric icon={ReceiptText} label="Sales recorded" value={String(metrics.salesCount)} detail="Completed receipts" />
        <Metric icon={ArrowUpRight} label="Sales total" value={money(metrics.salesTotalMinor)} detail="Returns are reported separately" />
        <Metric icon={RotateCcw} label="Returns recorded" value={String(metrics.returnsCount)} detail={`Return total ${money(metrics.returnTotalMinor)}`} />
        {showProfit && <Metric
          icon={PackageCheck}
          label="Gross profit"
          value={metrics.grossProfitMinor == null ? 'Unavailable' : money(metrics.grossProfitMinor)}
          detail={metrics.salesWithMissingCost
            ? 'Inventory cost data is incomplete'
            : 'Based on recorded inventory costs'}
        />}
      </div>
      <Card className="mt-4 p-5">
        <div className="mb-3">
          <h3 className="font-display text-lg font-semibold">Top products</h3>
          <p className="mt-1 text-xs text-cafe-muted">Ranked by total quantity sold</p>
        </div>
        {metrics.topProducts.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {metrics.topProducts.map((product, index) => (
              <div key={product.productId ?? product.productName} className="flex items-center gap-3 rounded-xl bg-cafe-cream/60 p-3">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white text-xs font-bold text-cafe-leaf">{String(index + 1).padStart(2, '0')}</span>
                <div className="min-w-0 flex-1">
                  <div className="break-words text-sm font-semibold">{product.productName}</div>
                  <div className="mt-1 text-[10px] text-cafe-muted">{product.quantity} sold</div>
                </div>
                <span className="text-xs font-bold">{money(product.salesMinor)}</span>
              </div>
            ))}
          </div>
        ) : <EmptyState title="No product sales in this period" detail="Completed sales will appear here." />}
      </Card>
    </section>
  );
}

function Metric({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: typeof ArrowUpRight;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between">
        <span className="text-xs font-semibold text-cafe-muted">{label}</span>
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-cafe-cream text-cafe-leaf"><Icon size={17} /></span>
      </div>
      <div className="mt-4 break-words font-display text-2xl font-bold tracking-tight">{value}</div>
      <div className="mt-2 text-[10px] text-cafe-muted">{detail}</div>
    </Card>
  );
}
