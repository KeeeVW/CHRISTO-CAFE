import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Award,
  Boxes,
  Clock,
  Coffee,
  Lightbulb,
  Moon,
  Package,
  Receipt,
  Sun,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Badge, Card, ErrorMessage, KpiCard, PageTitle, SectionTitle, SegmentedControl, Spinner } from '../components/ui';
import { BarSeries, ChartFrame, DonutChart, RankingList, TrendChart } from '../components/charts';
import { PeriodFilter } from '../components/period-filter';
import { api } from '../lib/api';
import {
  aggregateDays,
  changeLabel,
  useAnalytics,
  type AnalyticsReport,
  type PeriodSelection,
  type ShiftSummary,
} from '../lib/analytics';
import { businessDateLabel, businessToday, money, percentText, timeOnly } from '../lib/format';
import { cairoGreeting } from './dashboard-page';

export const PAYMENT_LABEL: Record<string, string> = { CASH: 'Cash', INSTAPAY: 'InstaPay', UNSPECIFIED: 'Not recorded' };

export function compactMoney(amountMinor: number): string {
  const pounds = amountMinor / 100;
  if (Math.abs(pounds) >= 1_000_000) return `EGP ${(pounds / 1_000_000).toFixed(1)}M`;
  if (Math.abs(pounds) >= 10_000) return `EGP ${(pounds / 1_000).toFixed(1)}k`;
  return `EGP ${Math.round(pounds).toLocaleString('en-US')}`;
}

export function hourName(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

export function ShiftTypeBadge({ type }: { type: 'MORNING' | 'NIGHT' }) {
  return type === 'MORNING'
    ? <Badge tone="morning"><Sun size={11} /> Morning</Badge>
    : <Badge tone="night"><Moon size={11} /> Night</Badge>;
}

export function AdminOverviewPage() {
  const { user } = useAuth();
  const today = businessToday();
  const [period, setPeriod] = useState<PeriodSelection>({ preset: 'today', customFrom: today, customTo: today });
  const [granularity, setGranularity] = useState<'day' | 'week' | 'month'>('day');
  const analytics = useAnalytics(period);
  const currentShift = useQuery({
    queryKey: ['shift-summary', 'current'],
    queryFn: () => api<ShiftSummary | null>('/shifts/current/summary'),
    refetchInterval: 30_000,
  });
  const report = analytics.data;

  return (
    <div>
      <PageTitle
        eyebrow="Business overview"
        title={`${cairoGreeting(new Date())}, ${user?.displayName.split(' ')[0] ?? ''}`}
        description="Sales, profit and expenses for the selected period. Figures use business days (08:00 → 08:00 Cairo time)."
      />
      <Card className="mb-5 p-3">
        <PeriodFilter value={period} onChange={setPeriod} />
      </Card>

      {analytics.error && <div className="mb-4"><ErrorMessage>{analytics.error instanceof Error ? analytics.error.message : 'Could not load the overview'}</ErrorMessage></div>}
      {!report && analytics.isLoading && <Spinner label="Loading the overview…" />}

      {report && (
        <div className={analytics.isFetching ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
          <KpiGrid report={report} currentShift={currentShift.data ?? null} />
          {!report.summary.costComplete && report.summary.revenueMinor > 0 && <CostCoverageNotice report={report} />}

          <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <ChartFrame
              title="Sales trend"
              description={granularity === 'day' ? 'Revenue per business day' : granularity === 'week' ? 'Revenue per week (Saturday start)' : 'Revenue per month'}
              actions={<SegmentedControl label="Trend granularity" value={granularity} onChange={setGranularity} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]} />}
            >
              <TrendChart
                data={aggregateDays(report.byDay, granularity)}
                xKey="key"
                series={[{ key: 'revenueMinor', name: 'Sales' }]}
                format={compactMoney}
                xFormat={(value) => granularity === 'month' ? businessDateLabel(`${value}-01`, { month: 'short', year: 'numeric' }) : businessDateLabel(String(value), { day: 'numeric', month: 'short' })}
                emptyText="No sales in this period"
              />
            </ChartFrame>
            <CurrentShiftPanel shift={currentShift.data ?? null} loading={currentShift.isLoading} />
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
            <ChartFrame title="Sales by hour" description={report.highlights.peakHour ? `Peak: ${hourName(report.highlights.peakHour.hour)} with ${report.highlights.peakHour.orders} orders` : 'Orders by hour of the day'}>
              <BarSeries
                data={report.byHour.map((row) => ({ hour: hourName(row.hour), revenueMinor: row.revenueMinor }))}
                xKey="hour"
                valueKey="revenueMinor"
                name="Sales"
                format={compactMoney}
                emptyText="No sales in this period"
                highlightIndex={report.highlights.peakHour ? report.byHour.findIndex((row) => row.hour === report.highlights.peakHour!.hour) : undefined}
              />
            </ChartFrame>
            <ChartFrame title="Payment methods" description="Share of sales by how customers paid">
              <DonutChart
                data={report.byPayment.map((row) => ({ key: row.method, name: PAYMENT_LABEL[row.method] ?? row.method, value: row.revenueMinor }))}
                format={money}
                emptyText="No sales in this period"
                otherLabel="Other"
              />
            </ChartFrame>
            <ChartFrame title="Sales by category" description="Revenue share per product category">
              <DonutChart
                data={report.categories.map((row) => ({ key: row.categoryId ?? 'none', name: row.name, value: row.revenueMinor }))}
                format={money}
                emptyText="No sales in this period"
                otherLabel="Other categories"
              />
            </ChartFrame>
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
            <Card className="p-4">
              <SectionTitle title="Best-selling products" description="By quantity sold" />
              <RankingList
                rows={report.rankings.bestSellers.slice(0, 8).map((row) => ({ key: row.productId, name: row.name, value: row.quantity }))}
                format={(value) => `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} sold`}
                emptyText="No sales in this period"
                secondary={(row) => money(report.products.find((product) => product.productId === row.key)?.revenueMinor ?? 0)}
              />
            </Card>
            <ShiftTypeComparison report={report} />
            <InsightsPanel report={report} />
          </div>
        </div>
      )}
    </div>
  );
}

function KpiGrid({ report, currentShift }: { report: AnalyticsReport; currentShift: ShiftSummary | null }) {
  const { summary, comparison, highlights } = report;
  const change = (key: keyof NonNullable<AnalyticsReport['comparison']>['change'], isMoney = true, invert = false) => {
    const label = changeLabel(comparison?.change[key], money, isMoney);
    return label ? { ...label, good: invert ? label.direction === 'down' : label.direction === 'up' } : null;
  };
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-5">
      <KpiCard label="Total sales" value={money(summary.revenueMinor)} icon={<TrendingUp size={16} />} change={change('revenueMinor')} detail="vs previous period" />
      <KpiCard label="Orders" value={summary.salesCount.toLocaleString('en-US')} icon={<Receipt size={16} />} change={change('salesCount', false)} />
      <KpiCard label="Average order value" value={money(summary.averageOrderMinor)} icon={<Coffee size={16} />} change={change('averageOrderMinor')} />
      <KpiCard
        label="Gross profit"
        value={money(summary.grossProfitMinor)}
        tone={summary.grossProfitMinor < 0 ? 'negative' : 'positive'}
        icon={<ArrowUpRight size={16} />}
        detail={summary.costComplete
          ? `Margin ${percentText(summary.grossMarginPercent)}`
          : <span className="text-amber-700">Costed sales only ({percentText(summary.costCoveragePercent)} of revenue)</span>}
      />
      <KpiCard label="Total expenses" value={money(summary.expensesMinor)} tone={summary.expensesMinor ? 'warning' : 'neutral'} icon={<Wallet size={16} />} detail={`${summary.expensesCount} recorded · ${percentText(summary.expenseToSalesPercent)} of sales`} />
      <KpiCard
        label="Net operating result"
        value={money(summary.netOperatingMinor)}
        tone={summary.netOperatingMinor < 0 ? 'negative' : 'positive'}
        icon={<ArrowDownLeft size={16} />}
        change={change('netOperatingMinor')}
        detail="Gross profit − expenses"
      />
      <KpiCard label="Stock purchases" value={money(summary.purchasesMinor)} icon={<Boxes size={16} />} detail="Shown separately · reaches profit through cost of goods sold" />
      <KpiCard
        label="Current shift"
        value={currentShift ? money(currentShift.finance.revenueMinor) : 'No open shift'}
        icon={currentShift?.type === 'NIGHT' ? <Moon size={16} /> : <Sun size={16} />}
        detail={currentShift ? `${currentShift.finance.salesCount} orders · ${currentShift.cashier.displayName}` : 'Opens from the Point of Sale'}
      />
      <KpiCard label="Best-selling product" value={<bdi>{highlights.bestProduct?.name ?? '—'}</bdi>} icon={<Award size={16} />} detail={highlights.bestProduct ? money(highlights.bestProduct.revenueMinor) : 'No sales yet'} />
      <KpiCard label="Best category" value={<bdi>{highlights.bestCategory?.name ?? '—'}</bdi>} icon={<Package size={16} />} detail={highlights.bestCategory ? money(highlights.bestCategory.revenueMinor) : 'No sales yet'} />
    </div>
  );
}

function CostCoverageNotice({ report }: { report: AnalyticsReport }) {
  const missing = report.rankings.missingCostProducts;
  return (
    <div role="status" className="mt-4 flex flex-wrap items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <AlertTriangle size={18} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          {money(report.summary.uncostedRevenueMinor)} of sales ({percentText(100 - (report.summary.costCoveragePercent ?? 0))}) has no cost data and is not counted as profit.
        </p>
        <p className="mt-1 text-xs">
          {missing.length} product(s) sold without a recipe or a stock price, for example {missing.slice(0, 4).map((row) => row.name).join(', ')}.
          Link them to stock items under Products (and record purchase prices) to measure their profit.
        </p>
      </div>
      <Link to="/products" className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100">Open products</Link>
    </div>
  );
}

function CurrentShiftPanel({ shift, loading }: { shift: ShiftSummary | null; loading: boolean }) {
  if (loading) return <Card className="p-4"><Spinner label="Loading the current shift…" /></Card>;
  if (!shift) {
    return (
      <Card className="flex flex-col justify-center p-6 text-center">
        <Clock className="mx-auto text-cafe-muted" />
        <p className="mt-3 font-semibold">No shift is open</p>
        <p className="mt-1 text-xs text-cafe-muted">A cashier opens a shift from the Point of Sale. Past shifts are in Shift history.</p>
        <Link to="/shifts" className="mx-auto mt-4 text-xs font-semibold text-cafe-leaf underline">Open shift history</Link>
      </Card>
    );
  }
  const finance = shift.finance;
  return (
    <Card className="flex min-w-0 flex-col p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Current shift #{shift.shiftNumber}</h3>
          <p className="text-xs text-cafe-muted">{shift.cashier.displayName} · opened {timeOnly(shift.openedAt)}</p>
        </div>
        <ShiftTypeBadge type={shift.type} />
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <Figure label="Sales" value={money(finance.revenueMinor)} />
        <Figure label="Orders" value={String(finance.salesCount)} />
        <Figure label="Avg. order" value={money(finance.averageOrderMinor)} />
        <Figure label="Gross profit" value={money(finance.grossProfitMinor ?? 0)} note={finance.costComplete === false ? 'costed only' : undefined} />
        <Figure label="Expenses" value={money(finance.expensesMinor ?? 0)} tone="out" />
        <Figure label="Net result" value={money(finance.netOperatingMinor ?? 0)} tone={(finance.netOperatingMinor ?? 0) < 0 ? 'out' : 'in'} />
      </dl>
      <p className="mt-4 text-[11px] font-bold uppercase tracking-wide text-cafe-muted">Recent activity</p>
      <ul className="scrollbar-thin mt-2 max-h-[180px] space-y-1.5 overflow-y-auto">
        {[...shift.activity].reverse().slice(0, 12).map((entry) => <ActivityRow key={entry.id} entry={entry} />)}
      </ul>
      <Link to="/shifts" className="mt-3 text-xs font-semibold text-cafe-leaf underline">Full shift details</Link>
    </Card>
  );
}

export function ActivityRow({ entry }: { entry: ShiftSummary['activity'][number] }) {
  const style = {
    IN: { badge: 'bg-emerald-50 text-emerald-800', sign: '+', label: 'In' },
    OUT: { badge: 'bg-red-50 text-red-800', sign: '−', label: 'Out' },
    STOCK: { badge: 'bg-sky-50 text-sky-800', sign: '', label: 'Stock' },
    EVENT: { badge: 'bg-cafe-cream text-cafe-muted', sign: '', label: 'Shift' },
  }[entry.direction];
  return (
    <li className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs odd:bg-cafe-cream/60">
      <span className={`w-12 shrink-0 rounded-md px-1.5 py-0.5 text-center text-[10px] font-bold ${style.badge}`}>{style.label}</span>
      <span className="w-14 shrink-0 text-cafe-muted">{timeOnly(entry.occurredAt)}</span>
      <span className="min-w-0 flex-1">
        <bdi className="block truncate font-medium">{entry.title}</bdi>
        {entry.detail && <bdi className="block truncate text-[11px] text-cafe-muted">{entry.detail}</bdi>}
      </span>
      {entry.amountMinor !== undefined && (
        <span className={`shrink-0 font-semibold ${entry.direction === 'IN' ? 'text-emerald-700' : entry.direction === 'OUT' ? 'text-red-700' : 'text-cafe-ink'}`}>
          {style.sign}{money(entry.amountMinor)}
        </span>
      )}
    </li>
  );
}

function Figure({ label, value, tone, note }: { label: string; value: string; tone?: 'in' | 'out'; note?: string }) {
  return (
    <div className="rounded-xl bg-cafe-cream/70 p-2.5">
      <dt className="text-[11px] text-cafe-muted">{label}</dt>
      <dd className={`mt-0.5 truncate text-sm font-bold ${tone === 'out' ? 'text-red-700' : tone === 'in' ? 'text-emerald-700' : ''}`}>{value}</dd>
      {note && <dd className="text-[10px] text-amber-700">{note}</dd>}
    </div>
  );
}

function ShiftTypeComparison({ report }: { report: AnalyticsReport }) {
  return (
    <Card className="p-4">
      <SectionTitle title="Morning vs Night" description="Shifts with sales in this period" />
      <div className="grid grid-cols-2 gap-3">
        {report.shiftTypes.map((row) => (
          <div key={row.type} className={`rounded-xl p-3 ring-1 ${row.type === 'MORNING' ? 'bg-amber-50/60 ring-amber-200' : 'bg-indigo-50/60 ring-indigo-200'}`}>
            <ShiftTypeBadge type={row.type} />
            <dl className="mt-3 space-y-1.5 text-xs">
              <Row label="Shifts" value={String(row.shifts)} />
              <Row label="Sales" value={money(row.revenueMinor)} />
              <Row label="Orders" value={String(row.orders)} />
              <Row label="Avg. per shift" value={money(row.averageRevenuePerShiftMinor)} />
              <Row label="Orders / shift" value={String(row.averageOrdersPerShift)} />
              <Row label="Avg. order" value={money(row.averageOrderMinor)} />
              <Row label="Expenses" value={money(row.expensesMinor)} />
            </dl>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-2"><dt className="text-cafe-muted">{label}</dt><dd className="font-semibold">{value}</dd></div>;
}

export function InsightsPanel({ report }: { report: AnalyticsReport }) {
  return (
    <Card className="p-4">
      <SectionTitle title="Insights" description="Calculated from the figures above" />
      <ul className="space-y-2">
        {report.insights.map((insight, index) => (
          <li key={index} className={`flex gap-2 rounded-xl px-3 py-2 text-xs leading-5 ${insight.tone === 'warning' ? 'bg-amber-50 text-amber-900' : insight.tone === 'positive' ? 'bg-emerald-50 text-emerald-900' : 'bg-cafe-cream text-cafe-ink'}`}>
            {insight.tone === 'warning' ? <AlertTriangle size={14} className="mt-0.5 shrink-0" /> : <Lightbulb size={14} className="mt-0.5 shrink-0" />}
            <span>{insight.text}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
