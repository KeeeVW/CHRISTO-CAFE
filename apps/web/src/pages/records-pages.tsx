import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Eye, Moon, Printer, Sun } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  ErrorMessage,
  KpiCard,
  Modal,
  PageTitle,
  Pagination,
  SearchInput,
  SegmentedControl,
  Select,
  Spinner,
} from '../components/ui';
import { PeriodFilter } from '../components/period-filter';
import { ReceiptDialog } from '../components/receipt-dialog';
import { ShiftReportDialog } from '../components/shift-report-dialog';
import { DrawerReconciliation } from '../components/pos-dialogs';
import { api } from '../lib/api';
import { rangeFor, shiftTypeOf, type PeriodSelection, type ShiftSummary, type ShiftType } from '../lib/analytics';
import { businessDate, businessToday, dateOnly, dateTime, money, numberText, timeOnly } from '../lib/format';
import { t, tError } from '../lib/i18n';
import { remoteSaleToRecord, type RemoteSale, type SaleRecord } from '../lib/records';

export type HistoryShift = {
  id: string;
  shiftNumber: number;
  shiftName: string;
  openedAt: string;
  closedAt: string | null;
  openingCashMinor: number;
  openUser: { id: string; username: string; displayName: string };
  salesCount: number;
  salesTotalMinor: number;
  type: ShiftType;
  grossProfitMinor?: number | null;
  salesWithMissingCost?: number;
  costComplete?: boolean;
  expensesMinor?: number;
  netOperatingMinor?: number;
};

/** Shift history straight from the server (newest first; the server keeps the list bounded). */
async function loadHistoryShifts(): Promise<HistoryShift[]> {
  const shifts = await api<Array<HistoryShift & { _count?: { sales: number } }>>('/shifts');
  return shifts
    .map((shift) => ({ ...shift, salesCount: shift.salesCount ?? shift._count?.sales ?? 0 }))
    .sort((left, right) => right.openedAt.localeCompare(left.openedAt));
}

// ====================================================================== shared helpers

export function paymentLabel(method: string | null | undefined): string {
  if (method === 'CASH') return t('Cash');
  if (method === 'INSTAPAY') return t('InstaPay');
  return t('Not recorded');
}

export function ShiftTypeTag({ type }: { type: ShiftType }) {
  return type === 'MORNING'
    ? <Badge tone="morning"><Sun size={11} /> {t('Morning')}</Badge>
    : <Badge tone="night"><Moon size={11} /> {t('Night')}</Badge>;
}

function receiptLabel(sale: SaleRecord): string {
  return t('Receipt #{number}', { number: sale.receiptNumber });
}

function itemSummary(sale: SaleRecord): string {
  return sale.lines.map((line) => `${numberText(line.quantity)}× ${line.productName}${line.optionName ? ` (${line.optionName})` : ''}`).join('، ');
}

function totalQuantity(sale: SaleRecord): number {
  return sale.lines.reduce((sum, line) => sum + line.quantity, 0);
}

type SalesHistoryResponse = {
  records: RemoteSale[];
  totals: { count: number; amountMinor: number };
  pagination: { page: number; pageSize: number; total: number };
};

const SALES_PAGE_SIZE = 25;

async function loadSalesHistory(
  query: { from: string; to: string; search: string; paymentMethod: string; shiftId: string; page: number },
): Promise<{ records: SaleRecord[]; total: number; amountMinor: number }> {
  const params = new URLSearchParams({ from: query.from, to: query.to, page: String(query.page), pageSize: String(SALES_PAGE_SIZE) });
  if (query.search.trim()) params.set('search', query.search.trim());
  if (query.paymentMethod) params.set('paymentMethod', query.paymentMethod);
  if (query.shiftId) params.set('shiftId', query.shiftId);
  const response = await api<SalesHistoryResponse>(`/sales/history?${params}`);
  return {
    records: response.records.map(remoteSaleToRecord),
    total: response.pagination.total,
    amountMinor: response.totals.amountMinor,
  };
}

// ====================================================================== Sales history

export function SalesPage() {
  const { user } = useAuth();
  const today = businessToday();
  const [period, setPeriod] = useState<PeriodSelection>({ preset: 'today', customFrom: today, customTo: today });
  const [search, setSearch] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [shiftId, setShiftId] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<SaleRecord | null>(null);
  const [printing, setPrinting] = useState<SaleRecord | null>(null);
  const range = rangeFor(period);
  const query = { from: range.from, to: range.to, search, paymentMethod, shiftId, page };

  const history = useQuery({
    queryKey: ['sales-history', user?.id, user?.role, JSON.stringify(query)],
    queryFn: () => loadSalesHistory(query),
    enabled: Boolean(user),
    placeholderData: (previous) => previous,
  });
  const shifts = useQuery({
    queryKey: ['sales-history-shifts', user?.id, user?.role],
    queryFn: loadHistoryShifts,
    enabled: Boolean(user),
  });
  const reset = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPage(1); };
  const data = history.data;

  return (
    <div>
      <PageTitle
        eyebrow={t('Receipts')}
        title={t('Sales history')}
        actions={<Badge>{t('{count} results', { count: numberText(data?.total ?? 0) })}</Badge>}
      />
      <Card className="mb-4 space-y-3 p-4">
        <PeriodFilter value={period} onChange={reset(setPeriod)} />
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <SearchInput value={search} onChange={reset(setSearch)} placeholder={t('Search receipt number, product or cashier')} />
          <Select aria-label={t('Payment method')} value={paymentMethod} onChange={(event) => reset(setPaymentMethod)(event.target.value)}>
            <option value="">{t('All payments')}</option>
            <option value="CASH">{t('Cash')}</option>
            <option value="INSTAPAY">{t('InstaPay')}</option>
            <option value="UNSPECIFIED">{t('Not recorded')}</option>
          </Select>
          <Select aria-label={t('Shift')} value={shiftId} onChange={(event) => reset(setShiftId)(event.target.value)}>
            <option value="">{t('All shifts')}</option>
            {(shifts.data ?? []).map((shift) => (
              <option key={shift.id} value={shift.id}>
                {shift.shiftNumber ? t('Shift #{number}', { number: shift.shiftNumber }) : t('Shift')} · {dateOnly(shift.openedAt)} · {shift.openUser.displayName}
              </option>
            ))}
          </Select>
        </div>
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <KpiCard label={t('Receipts shown')} value={numberText(data?.total ?? 0)} />
        <KpiCard label={t('Total sales')} value={money(data?.amountMinor ?? 0)} />
        <KpiCard label={t('Average order')} value={money(data?.total ? Math.round(data.amountMinor / data.total) : 0)} />
      </div>

      {history.error && <div className="mb-4"><ErrorMessage>{tError(history.error instanceof Error ? history.error.message : null)}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {!data && history.isLoading ? <Spinner label={t('Loading…')} /> : data?.records.length ? (
          <>
            <DataTable minWidth={980}>
              <thead>
                <tr>
                  <th>{t('Receipt')}</th><th>{t('Date')}</th><th>{t('Time')}</th><th>{t('Items')}</th>
                  <th className="text-end">{t('Quantity')}</th><th className="text-end">{t('Total')}</th>
                  <th>{t('Payment')}</th><th>{t('Cashier')}</th><th>{t('Shift')}</th><th><span className="sr-only">{t('Details')}</span></th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((sale) => (
                  <tr key={sale.id} className={`is-clickable ${selected?.id === sale.id ? 'is-selected' : ''}`} onClick={() => setSelected(sale)}>
                    <td className="whitespace-nowrap font-semibold">#{sale.receiptNumber}{sale.tableNumber ? <span className="ms-1 text-[10px] font-normal text-cafe-muted">· {t('Table {number}', { number: sale.tableNumber })}</span> : null}</td>
                    <td className="whitespace-nowrap">{dateOnly(sale.occurredAt)}</td>
                    <td className="whitespace-nowrap">{timeOnly(sale.occurredAt)}</td>
                    <td className="max-w-[280px]"><bdi className="block truncate" title={itemSummary(sale)}>{itemSummary(sale)}</bdi></td>
                    <td className="text-end">{numberText(totalQuantity(sale))}</td>
                    <td className="whitespace-nowrap text-end font-semibold">{money(sale.totalMinor)}</td>
                    <td>{paymentLabel(sale.paymentMethod)}</td>
                    <td><bdi>{sale.cashierName ?? '—'}</bdi></td>
                    <td className="whitespace-nowrap">{sale.shiftNumber ? `#${sale.shiftNumber}` : '—'}</td>
                    <td><Button variant="ghost" size="sm" aria-label={t('Receipt details')} onClick={(event) => { event.stopPropagation(); setSelected(sale); }}><Eye size={14} /></Button></td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            <Pagination
              page={page}
              pageSize={SALES_PAGE_SIZE}
              total={data.total}
              onPage={setPage}
              labels={{ previous: t('Previous'), next: t('Next'), summary: t('Page {page} of {pages}', { page: numberText(page), pages: numberText(Math.max(1, Math.ceil(data.total / SALES_PAGE_SIZE))) }) }}
            />
          </>
        ) : <div className="p-5"><EmptyState title={t('No sales found')} detail={t('Try a different search or a wider date range.')} /></div>}
      </Card>

      {selected && <ReceiptDetails sale={selected} onClose={() => setSelected(null)} onPrint={() => { setPrinting(selected); setSelected(null); }} />}
      {printing && <ReceiptDialog sale={printing} onClose={() => setPrinting(null)} />}
    </div>
  );
}

export function ReceiptDetails({ sale, onClose, onPrint }: { sale: SaleRecord; onClose: () => void; onPrint: () => void }) {
  return (
    <Modal
      title={receiptLabel(sale)}
      description={dateTime(sale.occurredAt)}
      onClose={onClose}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('Close')}</Button>
          <Button onClick={onPrint}><Printer size={16} /> {t('Print receipt')}</Button>
        </>
      )}
    >
      <dl className="mb-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <InfoTile label={t('Shift')} value={sale.shiftNumber ? `#${sale.shiftNumber}` : '—'} />
        <InfoTile label={t('Cashier')} value={sale.cashierName ?? '—'} />
        <InfoTile label={t('Payment')} value={paymentLabel(sale.paymentMethod)} />
        <InfoTile label={t('Order type')} value={`${sale.orderType === 'DINE_IN' ? t('Dine in') : t('Takeaway')}${sale.tableNumber ? ` · ${t('Table {number}', { number: sale.tableNumber })}` : ''}`} />
      </dl>
      {sale.customerName && <p className="mb-3 text-xs"><span className="text-cafe-muted">{t('Customer')}: </span><bdi>{sale.customerName}</bdi></p>}
      <DataTable minWidth={420}>
        <thead><tr><th>{t('Items')}</th><th className="text-end">{t('Quantity')}</th><th className="text-end">{t('Unit price')}</th><th className="text-end">{t('Line total')}</th></tr></thead>
        <tbody>
          {sale.lines.map((line, index) => (
            <tr key={line.id ?? index}>
              <td><bdi>{line.productName}</bdi>{line.optionName && <span className="block text-[11px] text-cafe-muted"><bdi>{line.optionName}</bdi></span>}</td>
              <td className="text-end">{numberText(line.quantity)}</td>
              <td className="text-end">{money(line.unitPriceMinor)}</td>
              <td className="text-end font-semibold">{money(line.lineTotalMinor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={3}>{t('Total')}</td><td className="text-end">{money(sale.totalMinor)}</td></tr></tfoot>
      </DataTable>
    </Modal>
  );
}

function InfoTile({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl bg-cafe-cream/70 p-2.5"><dt className="text-[11px] text-cafe-muted">{label}</dt><dd className="mt-0.5 truncate font-semibold"><bdi>{value}</bdi></dd></div>;
}

// ====================================================================== Shift history

function shiftTypeFor(shift: HistoryShift): ShiftType {
  return shift.type ?? shiftTypeOf({ username: shift.openUser.username, shiftName: shift.shiftName, openedAt: shift.openedAt });
}

export function ShiftsPage() {
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | ShiftType>('ALL');
  const [details, setDetails] = useState<HistoryShift | null>(null);
  const [reportShift, setReportShift] = useState<HistoryShift | null>(null);
  const shiftsQuery = useQuery({
    queryKey: ['shifts', user?.id, user?.role],
    queryFn: loadHistoryShifts,
    enabled: Boolean(user),
  });
  const rows = shiftsQuery.data ?? [];
  const visibleRows = useMemo(() => rows.filter((shift) => {
    if (typeFilter !== 'ALL' && shiftTypeFor(shift) !== typeFilter) return false;
    const term = search.trim().replace(/^#/, '').toLocaleLowerCase();
    if (!term) return true;
    return [String(shift.shiftNumber), shift.shiftName, shift.openUser.displayName, shift.openUser.username, businessDate(shift.openedAt)]
      .some((value) => value.toLocaleLowerCase().includes(term));
  }), [rows, search, typeFilter]);

  return (
    <div>
      <PageTitle eyebrow={admin ? t('Shift history') : t('Your shifts')} title={t('Shift history')} actions={<Badge>{numberText(visibleRows.length)} / {numberText(rows.length)}</Badge>} />
      <Card className="mb-4 flex flex-wrap items-center gap-3 p-4">
        <SearchInput className="min-w-[240px] flex-1" value={search} onChange={setSearch} placeholder={t('Search shift number or date')} />
        <SegmentedControl
          label={t('Shift')}
          value={typeFilter}
          onChange={setTypeFilter}
          options={[{ value: 'ALL', label: t('All') }, { value: 'MORNING', label: t('Morning') }, { value: 'NIGHT', label: t('Night') }]}
        />
      </Card>
      {shiftsQuery.error && <div className="mb-4"><ErrorMessage>{tError(shiftsQuery.error instanceof Error ? shiftsQuery.error.message : t('Could not load shift history'))}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {shiftsQuery.isLoading ? <Spinner label={t('Loading…')} /> : visibleRows.length ? (
          <DataTable minWidth={admin ? 1180 : 860}>
            <thead>
              <tr>
                <th>{t('Shift')}</th><th>{t('Status')}</th><th>{t('Opened')}</th><th>{t('Closed')}</th><th>{t('Cashier')}</th>
                <th className="text-end">{t('Orders')}</th><th className="text-end">{t('Sales')}</th>
                {admin && <><th className="text-end">Gross profit</th><th className="text-end">Expenses</th><th className="text-end">Result</th></>}
                <th><span className="sr-only">{t('Details')}</span></th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((shift) => {
                const type = shiftTypeFor(shift);
                return (
                  <tr key={shift.id} className={`is-clickable ${type === 'MORNING' ? 'shift-row-morning' : 'shift-row-night'}`} onClick={() => setDetails(shift)}>
                    <td className="whitespace-nowrap"><span className="font-semibold">#{shift.shiftNumber ?? '—'}</span> <ShiftTypeTag type={type} /></td>
                    <td>{shift.closedAt ? <Badge>{t('Closed')}</Badge> : <Badge tone="success">{t('Open')}</Badge>}</td>
                    <td className="whitespace-nowrap">{dateTime(shift.openedAt)}</td>
                    <td className="whitespace-nowrap">{shift.closedAt ? dateTime(shift.closedAt) : '—'}</td>
                    <td><bdi>{shift.openUser.displayName}</bdi></td>
                    <td className="text-end">{numberText(shift.salesCount ?? 0)}</td>
                    <td className="whitespace-nowrap text-end font-semibold">{money(shift.salesTotalMinor ?? 0)}</td>
                    {admin && (
                      <>
                        <td className="whitespace-nowrap text-end">{shift.grossProfitMinor == null ? '—' : money(shift.grossProfitMinor)}</td>
                        <td className="whitespace-nowrap text-end text-red-700">{shift.expensesMinor ? money(shift.expensesMinor) : '—'}</td>
                        <td className={`whitespace-nowrap text-end font-semibold ${(shift.netOperatingMinor ?? 0) < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{shift.netOperatingMinor == null ? '—' : money(shift.netOperatingMinor)}</td>
                      </>
                    )}
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); setDetails(shift); }}><Eye size={14} /> {t('Details')}</Button>
                        <Button variant="ghost" size="sm" aria-label={t('Print report')} onClick={(event) => { event.stopPropagation(); setReportShift(shift); }}><Printer size={14} /></Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        ) : <div className="p-5"><EmptyState title={t('No shifts yet')} detail={t('A shift is created when you open one from the Point of Sale.')} /></div>}
      </Card>
      {details && <ShiftDetails shift={details} admin={admin} onClose={() => setDetails(null)} onPrint={() => { setReportShift(details); setDetails(null); }} />}
      {reportShift && user && <ShiftReportDialog shift={reportShift} currentUser={user} onClose={() => setReportShift(null)} />}
    </div>
  );
}

function formatDuration(openedAt: string, closedAt: string | null): string {
  const minutes = Math.max(0, Math.floor(((closedAt ? new Date(closedAt) : new Date()).getTime() - new Date(openedAt).getTime()) / 60_000));
  return t('{hours}h {minutes}m', { hours: numberText(Math.floor(minutes / 60)), minutes: numberText(minutes % 60) });
}

function ShiftDetails({ shift, admin, onClose, onPrint }: { shift: HistoryShift; admin: boolean; onClose: () => void; onPrint: () => void }) {
  const summary = useQuery({
    queryKey: ['shift-summary', shift.id],
    queryFn: () => api<ShiftSummary>(`/shifts/${encodeURIComponent(shift.id)}/summary`),
    retry: false,
  });
  const data = summary.data;
  const type = shiftTypeFor(shift);
  const finance = data?.finance;
  return (
    <Modal
      title={t('Shift #{number}', { number: shift.shiftNumber ?? '—' })}
      description={<span className="inline-flex flex-wrap items-center gap-2"><ShiftTypeTag type={type} /> <bdi>{shift.openUser.displayName}</bdi></span>}
      onClose={onClose}
      size="xl"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('Close')}</Button>
          <Button onClick={onPrint}><Printer size={16} /> {t('Print report')}</Button>
        </>
      )}
    >
      {summary.isLoading && <Spinner label={t('Loading…')} />}
      {summary.error && <ErrorMessage>{tError(summary.error instanceof Error ? summary.error.message : t('Could not load the shift'))}</ErrorMessage>}
      {data && finance && (
        <div className="space-y-5">
          <section>
            <h3 className="mb-2 text-sm font-semibold">{t('Overview of the shift')}</h3>
            <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <InfoTile label={t('Opened')} value={dateTime(data.openedAt)} />
              <InfoTile label={t('Closed')} value={data.closedAt ? dateTime(data.closedAt) : t('Open')} />
              <InfoTile label={t('Duration')} value={formatDuration(data.openedAt, data.closedAt)} />
              <InfoTile label={t('Opening cash')} value={money(data.openingCashMinor)} />
            </dl>
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">{admin ? 'Financial summary' : t('Sales')}</h3>
            <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <InfoTile label={t('Sales')} value={money(finance.revenueMinor)} />
              <InfoTile label={t('Orders')} value={numberText(finance.salesCount)} />
              <InfoTile label={t('Average order')} value={money(finance.averageOrderMinor)} />
              {admin && (
                <>
                  <InfoTile label="Cost of goods sold" value={money(finance.cogsMinor ?? 0)} />
                  <InfoTile label="Gross profit" value={money(finance.grossProfitMinor ?? 0)} />
                  <InfoTile label="Expenses" value={money(finance.expensesMinor ?? 0)} />
                  <InfoTile label="Net result" value={money(finance.netOperatingMinor ?? 0)} />
                  <InfoTile label="Stock purchases (separate)" value={money(finance.purchasesMinor ?? 0)} />
                </>
              )}
            </dl>
            {admin && <p className="mt-2 text-[11px] text-cafe-muted">Gross profit = sales − cost of goods sold (a product without a cost counts at its full price) · Net result = gross profit − expenses · stock purchases are shown separately and are not subtracted.</p>}
          </section>
          {data.cash && (
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('Drawer check')}</h3>
              <DrawerReconciliation cash={data.cash} />
            </section>
          )}
          {data.expenses && data.expenses.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('Expenses during this shift')}</h3>
              <ul className="space-y-1 text-xs">
                {data.expenses.map((expense) => (
                  <li key={expense.id} className="flex justify-between gap-2 rounded-lg bg-cafe-cream/60 px-3 py-2">
                    <span className="min-w-0"><bdi className="block truncate">{expense.description}</bdi><span className="text-[10px] text-cafe-muted">{timeOnly(expense.occurredAt)} · {expense.category ?? t('Other / not listed')} · <bdi>{expense.recordedBy}</bdi></span></span>
                    <span className="whitespace-nowrap font-semibold">{money(expense.amountMinor)} · {paymentLabel(expense.paymentMethod)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('Payments')}</h3>
              <ul className="space-y-1 text-xs">
                {data.payments.map((row) => <li key={row.method} className="flex justify-between rounded-lg bg-cafe-cream/60 px-3 py-2"><span>{paymentLabel(row.method === 'UNSPECIFIED' ? null : row.method)} · {numberText(row.orders)}</span><span className="font-semibold">{money(row.revenueMinor)}</span></li>)}
                {!data.payments.length && <li className="text-cafe-muted">{t('No sales yet in this shift.')}</li>}
              </ul>
            </section>
            <section>
              <h3 className="mb-2 text-sm font-semibold">{t('Top products')}</h3>
              <ul className="space-y-1 text-xs">
                {data.topProducts.map((row) => <li key={row.productId} className="flex justify-between gap-2 rounded-lg bg-cafe-cream/60 px-3 py-2"><bdi className="truncate">{row.name}</bdi><span className="whitespace-nowrap">{numberText(row.quantity)} · <strong>{money(row.revenueMinor)}</strong></span></li>)}
                {!data.topProducts.length && <li className="text-cafe-muted">{t('No sales yet in this shift.')}</li>}
              </ul>
            </section>
          </div>
          <section>
            <h3 className="mb-2 text-sm font-semibold">{t('Activity')}</h3>
            <ol className="scrollbar-thin max-h-[260px] space-y-1 overflow-y-auto">
              {data.activity.map((entry) => (
                <li key={entry.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs odd:bg-cafe-cream/60">
                  <span className={`w-14 shrink-0 rounded-md px-1.5 py-0.5 text-center text-[10px] font-bold ${entry.direction === 'IN' ? 'bg-emerald-50 text-emerald-800' : entry.direction === 'OUT' ? 'bg-red-50 text-red-800' : entry.direction === 'STOCK' ? 'bg-sky-50 text-sky-800' : 'bg-cafe-cream text-cafe-muted'}`}>
                    {entry.direction === 'IN' ? t('Sale') : entry.direction === 'OUT' ? 'Expense' : entry.direction === 'STOCK' ? 'Stock' : t('Shift')}
                  </span>
                  <span className="w-16 shrink-0 text-cafe-muted">{timeOnly(entry.occurredAt)}</span>
                  <span className="min-w-0 flex-1">
                    <bdi className="block truncate font-medium">{entry.kind === 'SALE' ? t('Receipt #{number}', { number: entry.reference ?? '' }) : entry.kind === 'SHIFT_OPENED' ? t('Shift opened') : entry.kind === 'SHIFT_CLOSED' ? t('Shift closed') : entry.title}</bdi>
                    {entry.detail && <bdi className="block truncate text-[11px] text-cafe-muted">{entry.detail}</bdi>}
                  </span>
                  {entry.amountMinor != null && <span className={`shrink-0 font-semibold ${entry.direction === 'IN' ? 'text-emerald-700' : entry.direction === 'OUT' ? 'text-red-700' : ''}`}>{entry.direction === 'IN' ? '+' : entry.direction === 'OUT' ? '−' : ''}{money(entry.amountMinor)}</span>}
                </li>
              ))}
            </ol>
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">{t('Receipts')} ({numberText(data.receipts.length)})</h3>
            <div className="space-y-1.5">
              {data.receipts.map((receipt) => (
                <details key={receipt.id} className="group rounded-xl border border-cafe-sand bg-white">
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2 text-xs">
                    <ChevronDown size={14} className="transition group-open:rotate-180" />
                    <span className="font-semibold">#{receipt.receiptNumber}</span>
                    <span className="text-cafe-muted">{timeOnly(receipt.occurredAt)}</span>
                    <span>{paymentLabel(receipt.paymentMethod)}</span>
                    {receipt.tableNumber ? <span className="text-cafe-muted">{t('Table {number}', { number: receipt.tableNumber })}</span> : null}
                    <span className="ms-auto font-semibold">{money(receipt.totalMinor)}</span>
                  </summary>
                  <ul className="border-t border-cafe-sand px-3 py-2 text-xs">
                    {receipt.lines.map((line) => (
                      <li key={line.id} className="flex justify-between gap-2 py-0.5">
                        <bdi>{numberText(line.quantity)}× {line.productName}{line.optionName ? ` (${line.optionName})` : ''}</bdi>
                        <span>{money(line.lineTotalMinor)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          </section>
        </div>
      )}
    </Modal>
  );
}
