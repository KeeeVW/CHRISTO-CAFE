import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Printer } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  DataTable,
  ErrorMessage,
  Input,
  KpiCard,
  PageTitle,
  SectionTitle,
  SegmentedControl,
  Select,
  Spinner,
} from '../components/ui';
import { BarSeries, ChartFrame, DonutChart, RankingList, TrendChart } from '../components/charts';
import { PeriodFilter, PRESETS } from '../components/period-filter';
import { api } from '../lib/api';
import {
  aggregateDays,
  changeLabel,
  rangeFor,
  useAnalytics,
  type AnalyticsFilters,
  type AnalyticsReport,
  type FinanceSummary,
  type PeriodSelection,
} from '../lib/analytics';
import { businessDateLabel, businessToday, dateOnly, dateTime, money, percentText } from '../lib/format';
import { compactMoney, hourName, InsightsPanel, PAYMENT_LABEL, ShiftTypeBadge } from './overview-page';

type Option = { id: string; name: string };

/** Each financial line, its formula and how it is computed — shown on screen and exported with the CSV. */
export const FORMULAS: Array<{ key: keyof FinanceSummary; label: string; formula: string }> = [
  { key: 'revenueMinor', label: 'Total sales (revenue)', formula: 'Sum of every receipt line total in the period' },
  { key: 'salesCount', label: 'Orders', formula: 'Number of completed receipts' },
  { key: 'averageOrderMinor', label: 'Average order value', formula: 'Total sales ÷ orders' },
  { key: 'costedRevenueMinor', label: 'Sales with known cost', formula: 'Sales of lines whose cost was known when sold (recipe or stock item)' },
  { key: 'uncostedRevenueMinor', label: 'Sales without cost data', formula: 'Total sales − sales with known cost (counted in profit at the price sold, with cost 0)' },
  { key: 'cogsMinor', label: 'Cost of goods sold', formula: 'Ingredient / stock cost recorded on each sold line (0 for a product without a cost)' },
  { key: 'grossProfitMinor', label: 'Gross profit', formula: 'Total sales − cost of goods sold' },
  { key: 'grossMarginPercent', label: 'Gross margin', formula: 'Gross profit ÷ total sales' },
  { key: 'expensesMinor', label: 'Operating expenses', formula: 'Sum of non-deleted expenses dated in the period' },
  { key: 'netOperatingMinor', label: 'Net operating result', formula: 'Gross profit − operating expenses' },
  { key: 'purchasesMinor', label: 'Stock purchases', formula: 'Stock received (quantity × unit cost). Shown separately: stock reaches profit through cost of goods sold, so it is never subtracted again' },
];

const PERCENT_KEYS = new Set<keyof FinanceSummary>(['grossMarginPercent', 'costCoveragePercent', 'expenseToSalesPercent']);
const COUNT_KEYS = new Set<keyof FinanceSummary>(['salesCount', 'expensesCount', 'purchasesCount']);

function formatValue(key: keyof FinanceSummary, value: FinanceSummary[keyof FinanceSummary]): string {
  if (value === null || value === undefined || typeof value === 'boolean') return '—';
  if (PERCENT_KEYS.has(key)) return percentText(value);
  if (COUNT_KEYS.has(key)) return value.toLocaleString('en-US');
  return money(value);
}

function changeText(current: number | null, previous: number | null, isPercent: boolean): { absolute: string; percent: string } {
  if (current === null || previous === null) return { absolute: '—', percent: '—' };
  const diff = current - previous;
  const absolute = isPercent ? `${diff > 0 ? '+' : ''}${Math.round(diff * 10) / 10} pts` : `${diff > 0 ? '+' : diff < 0 ? '−' : ''}${Math.abs(diff).toLocaleString('en-US')}`;
  if (isPercent) return { absolute, percent: '—' };
  if (previous === 0) return { absolute, percent: current === 0 ? '0%' : 'new' };
  return { absolute, percent: `${diff > 0 ? '+' : ''}${Math.round((diff / Math.abs(previous)) * 1000) / 10}%` };
}

// ---------------------------------------------------------------- CSV export

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  // Neutralise spreadsheet formulas; quote everything else that needs it.
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const pounds = (minor: number | null | undefined) => (minor === null || minor === undefined ? '' : (minor / 100).toFixed(2));

/** Builds the CSV text for a report. Money columns are in EGP with two decimals. */
export function buildReportCsv(report: AnalyticsReport, meta: { title: string; rangeLabel: string; filters: string[]; exportedAt: Date }): string {
  const rows: unknown[][] = [];
  const blank = () => rows.push([]);
  rows.push([meta.title]);
  rows.push(['Period', meta.rangeLabel]);
  rows.push(['From (UTC)', report.range.from, 'To (UTC, exclusive)', report.range.to]);
  rows.push(['Exported', meta.exportedAt.toISOString(), new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }).format(meta.exportedAt) + ' Cairo']);
  rows.push(['Filters', meta.filters.length ? meta.filters.join('; ') : 'None']);
  rows.push(['Currency', 'EGP']);
  blank();
  rows.push(['FINANCIAL SUMMARY']);
  rows.push(['Metric', 'This period', 'Previous period', 'Change (percentage points for margins)', 'Change %', 'Formula']);
  for (const line of FORMULAS) {
    const current = report.summary[line.key] as number | null;
    const previous = report.comparison ? report.comparison.summary[line.key] as number | null : null;
    const isPercent = PERCENT_KEYS.has(line.key);
    const isCount = COUNT_KEYS.has(line.key);
    const show = (value: number | null) => value === null ? '' : isPercent || isCount ? value : pounds(value);
    // Plain signed numbers (no leading "+") so spreadsheets read them as numbers, not as text or formulas.
    const both = report.comparison && current !== null && previous !== null;
    const diff = both ? current! - previous! : null;
    const absolute = diff === null ? '' : isPercent ? Math.round(diff * 10) / 10 : isCount ? diff : pounds(diff);
    const percent = diff === null || isPercent ? '' : previous === 0
      ? (current === 0 ? '0%' : 'new')
      : `${Math.round((diff / Math.abs(previous!)) * 1000) / 10}%`;
    rows.push([line.label, show(current), report.comparison ? show(previous) : '', absolute, percent, line.formula]);
  }
  blank();
  rows.push(['SALES BY DAY']);
  rows.push(['Business date', 'Orders', 'Sales', 'Gross profit', 'Expenses', 'Average order']);
  for (const day of report.byDay) rows.push([day.date, day.orders, pounds(day.revenueMinor), pounds(day.grossProfitMinor), pounds(day.expensesMinor), pounds(day.averageOrderMinor)]);
  blank();
  rows.push(['PRODUCTS']);
  rows.push(['Product', 'Category', 'Quantity', 'Orders', 'Sales', 'Cost of goods sold', 'Gross profit', 'Margin %', 'Sales without cost data']);
  for (const product of report.products) {
    rows.push([product.name, product.categoryName ?? 'Uncategorized', product.quantity, product.orders, pounds(product.revenueMinor), pounds(product.cogsMinor), pounds(product.grossProfitMinor), product.grossMarginPercent ?? '', pounds(product.uncostedRevenueMinor)]);
  }
  blank();
  rows.push(['CATEGORIES']);
  rows.push(['Category', 'Products sold', 'Quantity', 'Sales', 'Gross profit', 'Margin %']);
  for (const category of report.categories) rows.push([category.name, category.products, category.quantity, pounds(category.revenueMinor), pounds(category.grossProfitMinor), category.grossMarginPercent ?? '']);
  blank();
  rows.push(['PAYMENT METHODS']);
  rows.push(['Method', 'Orders', 'Sales']);
  for (const payment of report.byPayment) rows.push([PAYMENT_LABEL[payment.method] ?? payment.method, payment.orders, pounds(payment.revenueMinor)]);
  blank();
  rows.push(['SALES BY HOUR (Cairo)']);
  rows.push(['Hour', 'Orders', 'Sales']);
  for (const hour of report.byHour) rows.push([hourName(hour.hour), hour.orders, pounds(hour.revenueMinor)]);
  blank();
  rows.push(['SHIFTS']);
  rows.push(['Shift', 'Type', 'Cashier', 'Opened', 'Closed', 'Orders', 'Sales', 'Gross profit', 'Expenses', 'Net result']);
  for (const shift of report.shifts) rows.push([`#${shift.shiftNumber}`, shift.type, shift.cashier, shift.openedAt, shift.closedAt ?? 'open', shift.orders, pounds(shift.revenueMinor), pounds(shift.grossProfitMinor), pounds(shift.expensesMinor), pounds(shift.netOperatingMinor)]);
  blank();
  rows.push(['EXPENSES BY CATEGORY']);
  rows.push(['Category', 'Count', 'Amount', 'Share %']);
  for (const expense of report.expensesByCategory) rows.push([expense.name, expense.count, pounds(expense.amountMinor), expense.sharePercent ?? '']);
  blank();
  rows.push(['INVENTORY CONSUMED BY SALES']);
  rows.push(['Item', 'Unit', 'Quantity', 'Cost value']);
  for (const item of report.inventoryConsumption) rows.push([item.name, item.unit, item.quantity, pounds(item.valueMinor)]);
  return '﻿' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function downloadCsv(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

// ---------------------------------------------------------------- monthly Excel file

/** Downloads the Arabic monthly workbook (the same file the backups keep in the Excel folder). */
function MonthlyWorkbookCard() {
  const [month, setMonth] = useState(() => businessToday().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function download(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/reports/monthly-workbook?month=${encodeURIComponent(month)}`, { credentials: 'include' });
      if (!response.ok || response.headers.get('x-christo-cafe-proxy') === 'api-unreachable') {
        const payload = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(payload?.message ?? `The file could not be created (${response.status})`);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `CHRISTO-CAFE-${month}.xlsx`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The file could not be created');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="no-print mb-5 flex flex-wrap items-end gap-3 p-4">
      <div className="min-w-[240px] flex-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><FileSpreadsheet size={16} className="text-cafe-leaf" /> Monthly Excel file (Arabic)</h2>
        <p className="mt-1 text-xs text-cafe-muted">
          One workbook per month (day 1, 08:00 until day 1 of the next month, 08:00): summary, every day, products sold, all expenses,
          shifts with the expected drawer, every receipt, purchases and stock. Backups also keep an up-to-date copy in the Excel folder.
        </p>
        {error && <div className="mt-2"><ErrorMessage>{error}</ErrorMessage></div>}
      </div>
      <Input type="month" aria-label="Month" value={month} max={businessToday().slice(0, 7)} onChange={(event) => setMonth(event.target.value)} className="w-44" />
      <Button onClick={() => void download()} disabled={busy || !month}><Download size={16} /> {busy ? 'Preparing…' : 'Download Excel'}</Button>
    </Card>
  );
}

// ---------------------------------------------------------------- page

export function ReportsPage() {
  const today = businessToday();
  const [period, setPeriod] = useState<PeriodSelection>({ preset: 'month', customFrom: today, customTo: today });
  const [filters, setFilters] = useState<AnalyticsFilters>({});
  const [granularity, setGranularity] = useState<'day' | 'week' | 'month'>('day');
  const analytics = useAnalytics(period, filters);
  const report = analytics.data;
  const range = rangeFor(period);

  const products = useQuery({ queryKey: ['report-filter-products'], queryFn: () => api<Array<Option & { active: boolean }>>('/admin/products') });
  const categories = useQuery({ queryKey: ['report-filter-categories'], queryFn: () => api<Option[]>('/admin/categories') });
  const users = useQuery({ queryKey: ['report-filter-users'], queryFn: () => api<Array<{ id: string; displayName: string; username: string; role: string }>>('/admin/users') });
  const shifts = useQuery({ queryKey: ['report-filter-shifts'], queryFn: () => api<Array<{ id: string; shiftNumber: number; shiftName: string; openedAt: string }>>('/shifts') });

  const rangeLabel = `${PRESETS.find((preset) => preset.value === period.preset)?.label ?? ''} · ${businessDateLabel(range.fromDate)}${range.toDate !== range.fromDate ? ` – ${businessDateLabel(range.toDate)}` : ''}`;
  const filterLabels = useMemo(() => {
    const labels: string[] = [];
    if (filters.productId) labels.push(`Product: ${products.data?.find((row) => row.id === filters.productId)?.name ?? filters.productId}`);
    if (filters.categoryId) labels.push(`Category: ${filters.categoryId === 'none' ? 'Uncategorized' : categories.data?.find((row) => row.id === filters.categoryId)?.name ?? filters.categoryId}`);
    if (filters.shiftId) labels.push(`Shift: #${shifts.data?.find((row) => row.id === filters.shiftId)?.shiftNumber ?? filters.shiftId}`);
    if (filters.cashierId) labels.push(`Cashier: ${users.data?.find((row) => row.id === filters.cashierId)?.displayName ?? filters.cashierId}`);
    if (filters.paymentMethod) labels.push(`Payment: ${PAYMENT_LABEL[filters.paymentMethod] ?? filters.paymentMethod}`);
    return labels;
  }, [filters, products.data, categories.data, shifts.data, users.data]);
  const setFilter = (key: keyof AnalyticsFilters) => (value: string) => setFilters((current) => ({ ...current, [key]: value || undefined }));

  function exportCsv() {
    if (!report) return;
    const exportedAt = new Date();
    downloadCsv(
      `christo-cafe-sales-report-${range.fromDate}-to-${range.toDate}.csv`,
      buildReportCsv(report, { title: 'CHRISTO CAFE — Sales & profitability report', rangeLabel, filters: filterLabels, exportedAt }),
    );
  }

  return (
    <div className="reports-page">
      <PageTitle
        eyebrow="Business reporting"
        title="Sales & profitability report"
        description="Every figure uses the same formulas as the Overview and Shift history. Products without cost data are flagged and never counted as profit."
        actions={(
          <div className="no-print flex gap-2">
            <Button variant="secondary" onClick={() => window.print()} disabled={!report}><Printer size={16} /> Print</Button>
            <Button onClick={exportCsv} disabled={!report}><Download size={16} /> Export CSV</Button>
          </div>
        )}
      />

      <MonthlyWorkbookCard />

      <Card className="no-print mb-5 space-y-3 p-4">
        <PeriodFilter value={period} onChange={setPeriod} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Select aria-label="Product" value={filters.productId ?? ''} onChange={(event) => setFilter('productId')(event.target.value)}>
            <option value="">All products</option>
            {(products.data ?? []).map((product) => <option key={product.id} value={product.id}>{product.name}{product.active ? '' : ' (inactive)'}</option>)}
          </Select>
          <Select aria-label="Category" value={filters.categoryId ?? ''} onChange={(event) => setFilter('categoryId')(event.target.value)}>
            <option value="">All categories</option>
            {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            <option value="none">Uncategorized</option>
          </Select>
          <Select aria-label="Shift" value={filters.shiftId ?? ''} onChange={(event) => setFilter('shiftId')(event.target.value)}>
            <option value="">All shifts</option>
            {(shifts.data ?? []).map((shift) => <option key={shift.id} value={shift.id}>#{shift.shiftNumber} · {shift.shiftName} · {dateOnly(shift.openedAt)}</option>)}
          </Select>
          <Select aria-label="Cashier" value={filters.cashierId ?? ''} onChange={(event) => setFilter('cashierId')(event.target.value)}>
            <option value="">All cashiers</option>
            {(users.data ?? []).map((account) => <option key={account.id} value={account.id}>{account.displayName} ({account.username})</option>)}
          </Select>
          <Select aria-label="Payment method" value={filters.paymentMethod ?? ''} onChange={(event) => setFilter('paymentMethod')(event.target.value)}>
            <option value="">All payments</option>
            <option value="CASH">Cash</option>
            <option value="INSTAPAY">InstaPay</option>
            <option value="UNSPECIFIED">Not recorded</option>
          </Select>
        </div>
        {filterLabels.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {filterLabels.map((label) => <Badge key={label} tone="info">{label}</Badge>)}
            <Button size="sm" variant="ghost" onClick={() => setFilters({})}>Clear filters</Button>
          </div>
        )}
      </Card>

      <p className="print-only mb-4 text-sm">{rangeLabel}{filterLabels.length ? ` · ${filterLabels.join(' · ')}` : ''} · printed {dateTime(new Date().toISOString())}</p>

      {analytics.isLoading && <Spinner label="Building report…" />}
      {analytics.error && <ErrorMessage>{analytics.error instanceof Error ? analytics.error.message : 'Could not load the report.'}</ErrorMessage>}
      {report && (
        <div className={`space-y-6 ${analytics.isFetching ? 'opacity-70 transition-opacity' : ''}`}>
          {report.expensesFilterNote && filterLabels.length > 0 && <p className="rounded-xl bg-sky-50 px-4 py-2 text-xs text-sky-900">{report.expensesFilterNote}</p>}
          <FinancialSection report={report} />

          <section>
            <SectionTitle title="Sales over time" description="Daily business dates run 08:00 to 08:00 Cairo time." actions={(
              <SegmentedControl label="Group by" value={granularity} onChange={setGranularity} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }, { value: 'month', label: 'Monthly' }]} />
            )} />
            <ChartFrame title="Sales and gross profit" description="Both in EGP on one scale" height={280}>
              <TrendChart
                data={aggregateDays(report.byDay, granularity)}
                xKey="key"
                series={[{ key: 'revenueMinor', name: 'Sales' }, { key: 'grossProfitMinor', name: 'Gross profit' }]}
                format={compactMoney}
                xFormat={(value) => granularity === 'month' ? String(value) : businessDateLabel(String(value), { day: 'numeric', month: 'short' })}
                emptyText="No sales in this period"
              />
            </ChartFrame>
            <div className="mt-2 flex gap-4 text-xs text-cafe-muted">
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 bg-[#257de0]" /> Sales</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 bg-[#f47230]" /> Gross profit</span>
            </div>
          </section>

          <section>
            <SectionTitle title="Time analysis" description={report.highlights.peakHour ? `Peak hour ${hourName(report.highlights.peakHour.hour)} · busiest day ${report.highlights.busiestWeekday?.name ?? '—'}` : undefined} />
            <div className="grid gap-4 lg:grid-cols-2">
              <ChartFrame title="Sales by hour (Cairo)">
                <BarSeries
                  data={report.byHour}
                  xKey="hour"
                  valueKey="revenueMinor"
                  name="Sales"
                  format={compactMoney}
                  xFormat={(value) => hourName(Number(value))}
                  highlightIndex={report.highlights.peakHour ? report.byHour.findIndex((row) => row.hour === report.highlights.peakHour?.hour) : undefined}
                  emptyText="No sales in this period"
                />
              </ChartFrame>
              <ChartFrame title="Sales by day of week" description="Average per business day of that weekday is in the table below">
                <BarSeries data={report.byWeekday} xKey="name" valueKey="revenueMinor" name="Sales" format={compactMoney} emptyText="No sales in this period" />
              </ChartFrame>
            </div>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <div>
              <SectionTitle title="Payment methods" />
              <ChartFrame title="Share of sales by payment" height={220}>
                <DonutChart data={report.byPayment.map((row) => ({ key: row.method, name: PAYMENT_LABEL[row.method] ?? row.method, value: row.revenueMinor }))} format={money} emptyText="No sales in this period" otherLabel="Other" />
              </ChartFrame>
            </div>
            <div>
              <SectionTitle title="Expenses" description={`${report.summary.expensesCount} recorded · ${percentText(report.summary.expenseToSalesPercent)} of sales`} />
              <ChartFrame title="Expenses by category" height={220}>
                <DonutChart data={report.expensesByCategory.map((row) => ({ key: row.categoryId ?? 'none', name: row.name, value: row.amountMinor }))} format={money} emptyText="No expenses in this period" otherLabel="Other categories" />
              </ChartFrame>
            </div>
          </section>

          <CategoryTable report={report} />
          <ProductSection report={report} />
          <ShiftSection report={report} />
          <InventoryTable report={report} />
          <InsightsPanel report={report} />
          <FormulaNotes />
          <p className="text-[11px] text-cafe-muted">Generated {dateTime(report.generatedAt)} · all times Africa/Cairo.</p>
        </div>
      )}
    </div>
  );
}

function FinancialSection({ report }: { report: AnalyticsReport }) {
  const { summary, comparison } = report;
  const kpi = (key: keyof NonNullable<AnalyticsReport['comparison']>['change'], isMoney = true) => {
    const label = changeLabel(comparison?.change[key], money, isMoney);
    return label ? { ...label, good: key === 'expensesMinor' ? label.direction === 'down' : label.direction === 'up' } : null;
  };
  return (
    <section>
      <SectionTitle title="Financial summary" description={comparison ? `Compared with ${dateOnly(comparison.from)} – ${dateOnly(new Date(new Date(comparison.to).getTime() - 1).toISOString())}` : undefined} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Total sales" value={money(summary.revenueMinor)} change={kpi('revenueMinor')} />
        <KpiCard label="Orders" value={summary.salesCount.toLocaleString('en-US')} change={kpi('salesCount', false)} detail={`Average order ${money(summary.averageOrderMinor)}`} />
        <KpiCard label="Gross profit" value={money(summary.grossProfitMinor)} tone={summary.grossProfitMinor < 0 ? 'negative' : 'positive'} change={kpi('grossProfitMinor')} detail={`Margin ${percentText(summary.grossMarginPercent)}`} />
        <KpiCard label="Net operating result" value={money(summary.netOperatingMinor)} tone={summary.netOperatingMinor < 0 ? 'negative' : 'positive'} change={kpi('netOperatingMinor')} detail="Gross profit − expenses" />
      </div>
      <Card className="mt-3 overflow-hidden">
        <DataTable minWidth={760}>
          <thead>
            <tr>
              <th>Metric</th><th className="text-end">This period</th>
              {comparison && <><th className="text-end">Previous period</th><th className="text-end">Change</th><th className="text-end">Change %</th></>}
            </tr>
          </thead>
          <tbody>
            {FORMULAS.map((line) => {
              const current = summary[line.key] as number | null;
              const previous = comparison ? comparison.summary[line.key] as number | null : null;
              const isPercent = PERCENT_KEYS.has(line.key);
              const change = changeText(current, previous, isPercent);
              const moneyChange = !isPercent && !COUNT_KEYS.has(line.key) && current !== null && previous !== null;
              return (
                <tr key={line.key}>
                  <td><span className="font-medium">{line.label}</span><span className="block text-[11px] text-cafe-muted">{line.formula}</span></td>
                  <td className="whitespace-nowrap text-end font-semibold">{formatValue(line.key, current)}</td>
                  {comparison && (
                    <>
                      <td className="whitespace-nowrap text-end text-cafe-muted">{formatValue(line.key, previous)}</td>
                      <td className="whitespace-nowrap text-end">{moneyChange ? `${current! - previous! > 0 ? '+' : current! - previous! < 0 ? '−' : ''}${money(Math.abs(current! - previous!))}` : change.absolute}</td>
                      <td className="whitespace-nowrap text-end">{change.percent}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      </Card>
    </section>
  );
}

function CategoryTable({ report }: { report: AnalyticsReport }) {
  const total = report.summary.revenueMinor || 1;
  return (
    <section>
      <SectionTitle title="Category analysis" />
      <Card className="overflow-hidden">
        <DataTable minWidth={760}>
          <thead><tr><th>Category</th><th className="text-end">Products sold</th><th className="text-end">Quantity</th><th className="text-end">Sales</th><th className="text-end">Share</th><th className="text-end">Gross profit</th><th className="text-end">Margin</th></tr></thead>
          <tbody>
            {report.categories.map((category) => (
              <tr key={category.categoryId ?? 'none'}>
                <td><bdi className="font-medium">{category.name}</bdi></td>
                <td className="text-end">{category.products}</td>
                <td className="text-end">{category.quantity.toLocaleString('en-US')}</td>
                <td className="text-end font-semibold">{money(category.revenueMinor)}</td>
                <td className="text-end">{percentText((category.revenueMinor / total) * 100)}</td>
                <td className="text-end">{category.grossProfitMinor === null ? '—' : money(category.grossProfitMinor)}</td>
                <td className="text-end">{percentText(category.grossMarginPercent)}</td>
              </tr>
            ))}
            {!report.categories.length && <tr><td colSpan={7} className="py-6 text-center text-cafe-muted">No sales in this period</td></tr>}
          </tbody>
        </DataTable>
      </Card>
    </section>
  );
}

function ProductSection({ report }: { report: AnalyticsReport }) {
  const [sort, setSort] = useState<'revenue' | 'quantity' | 'profit' | 'margin'>('revenue');
  const rows = [...report.products].sort((a, b) => {
    if (sort === 'quantity') return b.quantity - a.quantity;
    if (sort === 'profit') return (b.grossProfitMinor ?? -Infinity) - (a.grossProfitMinor ?? -Infinity);
    if (sort === 'margin') return (b.grossMarginPercent ?? -Infinity) - (a.grossMarginPercent ?? -Infinity);
    return b.revenueMinor - a.revenueMinor;
  });
  const { rankings } = report;
  return (
    <section>
      <SectionTitle title="Product analysis" description={`${report.products.length} products sold · ${rankings.unsoldProductCount} active products had no sales`} />
      <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card className="p-4"><h3 className="mb-3 text-sm font-semibold">Best sellers (quantity)</h3>
          <RankingList rows={rankings.bestSellers.map((row) => ({ key: row.productId, name: row.name, value: row.quantity }))} format={(value) => `${value.toLocaleString('en-US')} sold`} emptyText="No sales" />
        </Card>
        <Card className="p-4"><h3 className="mb-3 text-sm font-semibold">Most profitable</h3>
          <RankingList rows={rankings.mostProfitable.map((row) => ({ key: row.productId, name: row.name, value: row.grossProfitMinor ?? 0 }))} format={money} emptyText="No sales" />
        </Card>
        <Card className="p-4"><h3 className="mb-3 text-sm font-semibold">Slow sellers</h3>
          <RankingList rows={rankings.slowSellers.map((row) => ({ key: row.productId, name: row.name, value: row.quantity }))} format={(value) => `${value.toLocaleString('en-US')} sold`} emptyText="No sales" />
          {rankings.unsoldProductCount > 0 && <p className="mt-3 text-[11px] text-cafe-muted">Not sold at all: {rankings.unsoldProducts.slice(0, 6).map((row) => row.name).join(', ')}{rankings.unsoldProductCount > 6 ? ` and ${rankings.unsoldProductCount - 6} more` : ''}</p>}
        </Card>
        <Card className="p-4"><h3 className="mb-3 text-sm font-semibold">Low margin (&lt; 30%)</h3>
          <RankingList rows={rankings.lowMargin.map((row) => ({ key: row.productId, name: row.name, value: row.grossMarginPercent ?? 0 }))} format={(value) => percentText(value)} emptyText="No low-margin products" />
        </Card>
      </div>
      {rankings.missingCostProducts.length > 0 && (
        <Card className="mb-4 p-4">
          <h3 className="text-sm font-semibold">Products sold without a cost</h3>
          <p className="mb-2 text-xs text-cafe-muted">Their sales count in gross profit at the full price sold (cost 0). Add a recipe or stock link only if you want their cost subtracted.</p>
          <ul className="flex flex-wrap gap-2 text-xs">
            {rankings.missingCostProducts.map((row) => <li key={row.productId} className="rounded-lg bg-cafe-cream px-2.5 py-1"><bdi>{row.name}</bdi> · {money(row.uncostedRevenueMinor)}</li>)}
          </ul>
        </Card>
      )}
      <Card className="overflow-hidden">
        <div className="no-print flex justify-end border-b border-cafe-sand p-3">
          <SegmentedControl label="Sort by" value={sort} onChange={setSort} options={[{ value: 'revenue', label: 'Sales' }, { value: 'quantity', label: 'Quantity' }, { value: 'profit', label: 'Profit' }, { value: 'margin', label: 'Margin' }]} />
        </div>
        <DataTable minWidth={900}>
          <thead><tr><th>Product</th><th>Category</th><th className="text-end">Quantity</th><th className="text-end">Orders</th><th className="text-end">Sales</th><th className="text-end">Cost of goods</th><th className="text-end">Gross profit</th><th className="text-end">Margin</th></tr></thead>
          <tbody>
            {rows.map((product) => (
              <tr key={product.productId}>
                <td><bdi className="font-medium">{product.name}</bdi></td>
                <td><bdi>{product.categoryName ?? 'Uncategorized'}</bdi></td>
                <td className="text-end">{product.quantity.toLocaleString('en-US')}</td>
                <td className="text-end">{product.orders}</td>
                <td className="text-end font-semibold">{money(product.revenueMinor)}</td>
                <td className="text-end">{money(product.cogsMinor)}</td>
                <td className="text-end">{product.grossProfitMinor === null ? '—' : money(product.grossProfitMinor)}</td>
                <td className="text-end">{percentText(product.grossMarginPercent)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={8} className="py-6 text-center text-cafe-muted">No sales in this period</td></tr>}
          </tbody>
        </DataTable>
      </Card>
    </section>
  );
}

function ShiftSection({ report }: { report: AnalyticsReport }) {
  return (
    <section>
      <SectionTitle title="Shift analysis" />
      <div className="mb-4 grid gap-4 md:grid-cols-2">
        {report.shiftTypes.map((type) => (
          <Card key={type.type} className="p-4">
            <div className="mb-2 flex items-center justify-between"><ShiftTypeBadge type={type.type} /><span className="text-xs text-cafe-muted">{type.shifts} shift(s)</span></div>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div><dt className="text-cafe-muted">Sales</dt><dd className="font-semibold">{money(type.revenueMinor)}</dd></div>
              <div><dt className="text-cafe-muted">Orders</dt><dd className="font-semibold">{type.orders}</dd></div>
              <div><dt className="text-cafe-muted">Average per shift</dt><dd className="font-semibold">{money(type.averageRevenuePerShiftMinor)}</dd></div>
              <div><dt className="text-cafe-muted">Average order</dt><dd className="font-semibold">{money(type.averageOrderMinor)}</dd></div>
              <div><dt className="text-cafe-muted">Gross profit</dt><dd className="font-semibold">{type.grossProfitMinor === null ? '—' : money(type.grossProfitMinor)}</dd></div>
              <div><dt className="text-cafe-muted">Expenses</dt><dd className="font-semibold">{money(type.expensesMinor)}</dd></div>
            </dl>
          </Card>
        ))}
      </div>
      <Card className="overflow-hidden">
        <DataTable minWidth={980}>
          <thead><tr><th>Shift</th><th>Cashier</th><th>Opened</th><th className="text-end">Orders</th><th className="text-end">Sales</th><th className="text-end">Average order</th><th className="text-end">Gross profit</th><th className="text-end">Expenses</th><th className="text-end">Net result</th></tr></thead>
          <tbody>
            {report.shifts.map((shift) => (
              <tr key={shift.shiftId}>
                <td className="whitespace-nowrap"><span className="font-semibold">#{shift.shiftNumber}</span> <ShiftTypeBadge type={shift.type} /></td>
                <td><bdi>{shift.cashier}</bdi></td>
                <td className="whitespace-nowrap">{dateTime(shift.openedAt)}</td>
                <td className="text-end">{shift.orders}</td>
                <td className="text-end font-semibold">{money(shift.revenueMinor)}</td>
                <td className="text-end">{money(shift.averageOrderMinor)}</td>
                <td className="text-end">{shift.grossProfitMinor === null ? '—' : money(shift.grossProfitMinor)}</td>
                <td className="text-end text-red-700">{shift.expensesMinor ? money(shift.expensesMinor) : '—'}</td>
                <td className={`text-end font-semibold ${shift.netOperatingMinor < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{money(shift.netOperatingMinor)}</td>
              </tr>
            ))}
            {!report.shifts.length && <tr><td colSpan={9} className="py-6 text-center text-cafe-muted">No shifts with sales in this period</td></tr>}
          </tbody>
        </DataTable>
      </Card>
    </section>
  );
}

function InventoryTable({ report }: { report: AnalyticsReport }) {
  if (!report.inventoryConsumption.length) return null;
  return (
    <section>
      <SectionTitle title="Inventory consumed by sales" description="Ingredients and stock used by the recipes of products sold in this period" />
      <Card className="overflow-hidden">
        <DataTable minWidth={560}>
          <thead><tr><th>Item</th><th className="text-end">Quantity used</th><th className="text-end">Cost value</th></tr></thead>
          <tbody>
            {report.inventoryConsumption.map((item) => (
              <tr key={item.itemId}>
                <td><bdi className="font-medium">{item.name}</bdi></td>
                <td className="text-end">{item.quantity.toLocaleString('en-US', { maximumFractionDigits: 3 })} {item.unit}</td>
                <td className="text-end">{item.valueMinor === null ? '—' : money(item.valueMinor)}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Card>
    </section>
  );
}

function FormulaNotes() {
  return (
    <details className="rounded-2xl border border-cafe-sand bg-white p-4 text-xs">
      <summary className="cursor-pointer text-sm font-semibold">How these figures are calculated</summary>
      <ul className="mt-3 space-y-1.5">
        {FORMULAS.map((line) => <li key={line.key}><strong>{line.label}:</strong> {line.formula}.</li>)}
        <li><strong>Comparison:</strong> the previous period of the same length (month-to-date is compared with the same days of the previous month). A change from zero is shown as “new”.</li>
        <li><strong>Filters:</strong> product, category and payment filters apply to sales; expenses follow the date range and shift filter only.</li>
        <li><strong>Returns:</strong> the returns workflow was removed in V2. Old return records are kept in the database for history but are not counted as expenses or deducted from sales.</li>
      </ul>
    </details>
  );
}
