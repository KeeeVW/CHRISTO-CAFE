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
import { api, ApiError } from '../lib/api';
import { isServerReachable } from '../lib/connectivity';
import { rangeFor, shiftTypeOf, type PeriodSelection, type ShiftSummary, type ShiftType } from '../lib/analytics';
import { businessDate, businessToday, dateOnly, dateTime, money, numberText, timeOnly } from '../lib/format';
import { t, tError } from '../lib/i18n';
import { localDb, type LocalSale, type LocalShift, type OutboxEntry } from '../lib/offline-db';

type RemoteSale = Omit<LocalSale, 'lines' | 'syncState'> & {
  user?: { displayName: string; username: string };
  shift?: { shiftNumber: number; shiftName: string };
  lines: Array<{
    id: string;
    productId: string;
    productNameSnapshot: string;
    optionId?: string | null;
    optionNameSnapshot: string | null;
    quantity: string;
    unitPriceMinor: number;
    lineTotalMinor: number;
  }>;
};

type SalesFilter = {
  shiftId?: string;
  from?: string;
  to?: string;
  search?: string;
};

export async function loadSales(
  userId: string,
  role: string,
  filter: SalesFilter = {},
): Promise<LocalSale[]> {
  const local = await localDb.sales.toArray();
  const localForUser = local.filter((sale) =>
    (role === 'ADMIN' || sale.userId === userId)
    && (!filter.shiftId || sale.shiftId === filter.shiftId)
    && (!filter.from || sale.occurredAt >= filter.from)
    && (!filter.to || sale.occurredAt < filter.to)
    && (!filter.search
      || sale.id.toLowerCase() === filter.search.toLowerCase()
      || (filter.shiftId
        && String(sale.receiptNumber ?? sale.provisionalReceiptNumber) === filter.search)),
  );
  if (!isServerReachable()) return localForUser.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  try {
    const params = new URLSearchParams();
    if (filter.shiftId) params.set('shiftId', filter.shiftId);
    if (filter.from) params.set('from', filter.from);
    if (filter.to) params.set('to', filter.to);
    if (filter.search) params.set('search', filter.search);
    const remote = await api<RemoteSale[]>(`/sales${params.size ? `?${params}` : ''}`);
    const merged = new Map<string, LocalSale>();
    const remoteLines = (sale: RemoteSale): LocalSale['lines'] => sale.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      productName: line.productNameSnapshot,
      optionId: line.optionId ?? null,
      optionName: line.optionNameSnapshot,
      quantity: Number(line.quantity),
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
    }));
    await Promise.all(remote.map(async (sale) => {
      // Keep the device copy in step with the server, including the server's
      // sale line ids (needed to link a return to a line while offline).
      const cached: Partial<LocalSale> = { syncState: 'SYNCED', receiptNumber: sale.receiptNumber, lines: remoteLines(sale) };
      const shiftNumber = sale.shift?.shiftNumber ?? sale.shiftNumber;
      const shiftName = sale.shift?.shiftName ?? sale.shiftName;
      const cashierName = sale.user?.displayName ?? sale.cashierName;
      const cashierUsername = sale.user?.username ?? sale.cashierUsername;
      if (shiftNumber !== undefined) cached.shiftNumber = shiftNumber;
      if (shiftName !== undefined) cached.shiftName = shiftName;
      if (cashierName !== undefined) cached.cashierName = cashierName;
      if (cashierUsername !== undefined) cached.cashierUsername = cashierUsername;
      await localDb.sales.update(sale.id, cached);
    }));
    for (const sale of remote) {
      merged.set(sale.id, {
        ...sale,
        syncState: 'SYNCED',
        shiftNumber: sale.shift?.shiftNumber ?? sale.shiftNumber,
        shiftName: sale.shift?.shiftName ?? sale.shiftName,
        cashierName: sale.user?.displayName ?? sale.cashierName,
        cashierUsername: sale.user?.username ?? sale.cashierUsername,
        lines: remoteLines(sale),
      });
    }
    for (const sale of localForUser) {
      const remoteSale = merged.get(sale.id);
      // The server's record is authoritative once a sale has synced; the device
      // copy only fills in display details the server response lacks.
      merged.set(sale.id, remoteSale
        ? {
            ...sale,
            ...remoteSale,
            shiftNumber: sale.shiftNumber ?? remoteSale.shiftNumber,
            shiftName: sale.shiftName ?? remoteSale.shiftName,
            cashierName: sale.cashierName ?? remoteSale.cashierName,
            cashierUsername: sale.cashierUsername ?? remoteSale.cashierUsername,
          }
        : sale);
    }
    return [...merged.values()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  } catch (error) {
    if (!isServerReachable() || (error instanceof ApiError && error.status === 0)) return localForUser.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    throw error;
  }
}

function statusBadge(state: LocalSale['syncState']): React.ReactNode {
  if (state === 'SYNCED') return <Badge tone="success">{t('Synced')}</Badge>;
  if (state === 'CONFLICT') return <Badge tone="danger">{t('Needs attention')}</Badge>;
  if (state === 'SYNCING') return <Badge tone="neutral">{t('Syncing')}</Badge>;
  return <Badge tone="warning">{t('Pending')}</Badge>;
}

export type HistoryShift = LocalShift & {
  shiftNumber?: number;
  openUser?: { displayName: string; username: string };
  type?: ShiftType;
  costComplete?: boolean;
  expensesMinor?: number;
  netOperatingMinor?: number;
};

function eventMatchesShift(event: OutboxEntry['event'], shiftId: string): boolean {
  if (event.type === 'SALE' || event.type === 'RETURN') {
    return event.payload.shiftId === shiftId;
  }
  return event.payload.id === shiftId;
}

function pendingEventsForShift(entries: OutboxEntry[], shiftId: string): number {
  return entries.filter((entry) =>
    entry.state !== 'SYNCED' && eventMatchesShift(entry.event, shiftId),
  ).length;
}

async function loadHistoryShifts(userId: string, role: string): Promise<HistoryShift[]> {
  const [local, localSales, outbox] = await Promise.all([
    localDb.shifts.toArray(),
    localDb.sales.toArray(),
    localDb.outbox.toArray(),
  ]);
  const localSummary = (shift: LocalShift): HistoryShift => {
    const sales = localSales.filter((sale) => sale.shiftId === shift.id);
    const pendingRecordCount = pendingEventsForShift(outbox, shift.id);
    const syncState = pendingRecordCount
      ? (outbox.some((entry) =>
          entry.state === 'CONFLICT' && eventMatchesShift(entry.event, shift.id),
        ) ? 'CONFLICT' : 'PENDING')
      : shift.syncState;
    return {
      ...shift,
      syncState,
      salesCount: sales.length,
      salesTotalMinor: sales.reduce((total, sale) => total + sale.totalMinor, 0),
      grossProfitMinor: null,
      salesWithMissingCost: 0,
      pendingRecordCount,
    };
  };
  if (!isServerReachable()) {
    return local
      .filter((shift) => role === 'ADMIN' || shift.userId === userId)
      .map(localSummary)
      .sort((left, right) => right.openedAt.localeCompare(left.openedAt));
  }
  try {
    const remote = await api<Array<{
      id: string;
      shiftName: string;
      shiftNumber: number;
      openedAt: string;
      closedAt: string | null;
      openingCashMinor: number;
      openUser: { id: string; username: string; displayName: string };
      _count: { sales: number };
      salesCount: number;
      salesTotalMinor: number;
      type: ShiftType;
      grossProfitMinor?: number | null;
      salesWithMissingCost?: number;
      costComplete?: boolean;
      expensesMinor?: number;
      netOperatingMinor?: number;
    }>>('/shifts');
    const remoteShifts: HistoryShift[] = remote.map((shift) => {
      const localShift = local.find((item) => item.id === shift.id);
      const unsyncedSales = localSales.filter((sale) =>
        sale.shiftId === shift.id && sale.syncState !== 'SYNCED',
      );
      const pendingRecordCount = pendingEventsForShift(outbox, shift.id);
      const syncState = outbox.some((entry) =>
        entry.state === 'CONFLICT' && eventMatchesShift(entry.event, shift.id),
      ) || localShift?.syncState === 'CONFLICT'
        ? 'CONFLICT'
        : pendingRecordCount || localShift?.syncState === 'PENDING'
          ? 'PENDING'
          : 'SYNCED';
      return {
        ...localShift,
        id: shift.id,
        userId: shift.openUser.id,
        username: shift.openUser.username,
        displayName: shift.shiftName,
        openedAt: shift.openedAt,
        closedAt: localShift?.syncState === 'PENDING' ? localShift.closedAt : shift.closedAt,
        openingCashMinor: shift.openingCashMinor,
        syncState,
        shiftNumber: shift.shiftNumber,
        salesCount: (shift.salesCount ?? shift._count.sales) + unsyncedSales.length,
        salesTotalMinor: shift.salesTotalMinor
          + unsyncedSales.reduce((total, sale) => total + sale.totalMinor, 0),
        grossProfitMinor: shift.grossProfitMinor,
        type: shift.type,
        costComplete: shift.costComplete,
        expensesMinor: shift.expensesMinor,
        netOperatingMinor: shift.netOperatingMinor,
        salesWithMissingCost: shift.salesWithMissingCost,
        pendingRecordCount,
        openUser: shift.openUser,
      };
    });
    await localDb.shifts.bulkPut(remoteShifts);
    const merged = new Map(remoteShifts.map((shift) => [shift.id, shift]));
    for (const shift of local) {
      if (role === 'ADMIN' || shift.userId === userId) {
        if (!merged.has(shift.id)) merged.set(shift.id, localSummary(shift));
      }
    }
    return [...merged.values()].sort((left, right) => right.openedAt.localeCompare(left.openedAt));
  } catch (error) {
    if (!isServerReachable() || (error instanceof ApiError && error.status === 0)) {
      return local
        .filter((shift) => role === 'ADMIN' || shift.userId === userId)
        .map(localSummary)
        .sort((left, right) => right.openedAt.localeCompare(left.openedAt));
    }
    throw error;
  }
}


// ====================================================================== shared helpers

export function remoteSaleToLocal(sale: RemoteSale): LocalSale {
  return {
    ...sale,
    syncState: 'SYNCED',
    shiftNumber: sale.shift?.shiftNumber ?? sale.shiftNumber,
    shiftName: sale.shift?.shiftName ?? sale.shiftName,
    cashierName: sale.user?.displayName ?? sale.cashierName,
    cashierUsername: sale.user?.username ?? sale.cashierUsername,
    lines: sale.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      productName: line.productNameSnapshot,
      optionId: line.optionId ?? null,
      optionName: line.optionNameSnapshot,
      quantity: Number(line.quantity),
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
    })),
  };
}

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

function receiptLabel(sale: LocalSale): string {
  return sale.receiptNumber !== undefined
    ? t('Receipt #{number}', { number: sale.receiptNumber })
    : t('Offline receipt P{number}', { number: sale.provisionalReceiptNumber ?? '?' });
}

function itemSummary(sale: LocalSale): string {
  return sale.lines.map((line) => `${numberText(line.quantity)}× ${line.productName}${line.optionName ? ` (${line.optionName})` : ''}`).join('، ');
}

function totalQuantity(sale: LocalSale): number {
  return sale.lines.reduce((sum, line) => sum + line.quantity, 0);
}

type SalesHistoryResponse = {
  records: RemoteSale[];
  totals: { count: number; amountMinor: number };
  pagination: { page: number; pageSize: number; total: number };
};

const SALES_PAGE_SIZE = 25;

/** Sales history: server pages when the server answers, device records otherwise. */
async function loadSalesHistory(
  user: { id: string; role: string },
  query: { from: string; to: string; search: string; paymentMethod: string; shiftId: string; page: number },
): Promise<{ records: LocalSale[]; total: number; amountMinor: number; offline: boolean }> {
  const matchesLocally = (sale: LocalSale) => {
    const term = query.search.trim().replace(/^#/, '').toLowerCase();
    return sale.occurredAt >= query.from && sale.occurredAt < query.to
      && (!query.shiftId || sale.shiftId === query.shiftId)
      && (!query.paymentMethod || (query.paymentMethod === 'UNSPECIFIED' ? !sale.paymentMethod : sale.paymentMethod === query.paymentMethod))
      && (!term
        || String(sale.receiptNumber ?? `p${sale.provisionalReceiptNumber}`) === term
        || sale.lines.some((line) => line.productName.toLowerCase().includes(term))
        || (sale.cashierName ?? '').toLowerCase().includes(term));
  };
  if (isServerReachable()) {
    try {
      const params = new URLSearchParams({ from: query.from, to: query.to, page: String(query.page), pageSize: String(SALES_PAGE_SIZE) });
      if (query.search.trim()) params.set('search', query.search.trim());
      if (query.paymentMethod) params.set('paymentMethod', query.paymentMethod);
      if (query.shiftId) params.set('shiftId', query.shiftId);
      const response = await api<SalesHistoryResponse>(`/sales/history?${params}`);
      return {
        records: response.records.map(remoteSaleToLocal),
        total: response.pagination.total,
        amountMinor: response.totals.amountMinor,
        offline: false,
      };
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 0)) throw error;
    }
  }
  const local = (await localDb.sales.toArray())
    .filter((sale) => (user.role === 'ADMIN' || sale.userId === user.id) && matchesLocally(sale))
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  return {
    records: local.slice((query.page - 1) * SALES_PAGE_SIZE, query.page * SALES_PAGE_SIZE),
    total: local.length,
    amountMinor: local.reduce((sum, sale) => sum + sale.totalMinor, 0),
    offline: true,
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
  const [selected, setSelected] = useState<LocalSale | null>(null);
  const [printing, setPrinting] = useState<LocalSale | null>(null);
  const range = rangeFor(period);
  const query = { from: range.from, to: range.to, search, paymentMethod, shiftId, page };

  const history = useQuery({
    queryKey: ['sales-history', user?.id, user?.role, JSON.stringify(query)],
    queryFn: () => loadSalesHistory(user!, query),
    enabled: Boolean(user),
    placeholderData: (previous) => previous,
  });
  const pending = useQuery({
    queryKey: ['sales-history-pending', user?.id],
    queryFn: async () => (await localDb.sales.toArray())
      .filter((sale) => sale.syncState !== 'SYNCED' && (user?.role === 'ADMIN' || sale.userId === user?.id))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
    enabled: Boolean(user),
    refetchInterval: 10_000,
  });
  const shifts = useQuery({
    queryKey: ['sales-history-shifts', user?.id, user?.role],
    queryFn: () => loadHistoryShifts(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const reset = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPage(1); };
  const data = history.data;
  const pendingSales = data?.offline ? [] : (pending.data ?? []).filter((sale) => !data?.records.some((record) => record.id === sale.id));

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
                {shift.shiftNumber ? t('Shift #{number}', { number: shift.shiftNumber }) : t('Shift')} · {dateOnly(shift.openedAt)} · {shift.openUser?.displayName ?? shift.displayName}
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

      {data?.offline && <p className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-900">{t('Showing saved sales from this device while the server is not responding.')}</p>}
      {pendingSales.length > 0 && (
        <Card className="mb-4 border-amber-200 p-4">
          <h2 className="text-sm font-semibold">{t('Waiting to be sent')} ({numberText(pendingSales.length)})</h2>
          <p className="mb-2 text-xs text-cafe-muted">{t('These sales are saved on this device and will be sent to the server automatically.')}</p>
          <ul className="space-y-1 text-xs">
            {pendingSales.slice(0, 10).map((sale) => (
              <li key={sale.id} className="flex flex-wrap items-center gap-2">
                {statusBadge(sale.syncState)}
                <span>{receiptLabel(sale)}</span>
                <span className="text-cafe-muted">{dateTime(sale.occurredAt)}</span>
                <span className="ms-auto font-semibold">{money(sale.totalMinor)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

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
                    <td className="whitespace-nowrap font-semibold">#{sale.receiptNumber ?? `P${sale.provisionalReceiptNumber ?? '?'}`}</td>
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

export function ReceiptDetails({ sale, onClose, onPrint }: { sale: LocalSale; onClose: () => void; onPrint: () => void }) {
  return (
    <Modal
      title={receiptLabel(sale)}
      description={<>{dateTime(sale.occurredAt)} · {statusBadge(sale.syncState)}</>}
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
        <InfoTile label={t('Order type')} value={sale.orderType === 'DINE_IN' ? t('Dine in') : t('Takeaway')} />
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
  return shift.type ?? shiftTypeOf({ username: shift.openUser?.username ?? shift.username, shiftName: shift.displayName, openedAt: shift.openedAt });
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
    queryFn: () => loadHistoryShifts(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const rows = shiftsQuery.data ?? [];
  const visibleRows = useMemo(() => rows.filter((shift) => {
    if (typeFilter !== 'ALL' && shiftTypeFor(shift) !== typeFilter) return false;
    const term = search.trim().replace(/^#/, '').toLocaleLowerCase();
    if (!term) return true;
    return [String(shift.shiftNumber ?? ''), shift.displayName, shift.openUser?.displayName ?? '', shift.openUser?.username ?? shift.username ?? '', businessDate(shift.openedAt)]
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
                    <td>{shift.pendingRecordCount ? <Badge tone="warning">{numberText(shift.pendingRecordCount)} {t('pending')}</Badge> : shift.closedAt ? statusBadge(shift.syncState) : <Badge tone="success">{t('Open')}</Badge>}</td>
                    <td className="whitespace-nowrap">{dateTime(shift.openedAt)}</td>
                    <td className="whitespace-nowrap">{shift.closedAt ? dateTime(shift.closedAt) : '—'}</td>
                    <td><bdi>{shift.openUser?.displayName ?? shift.displayName}</bdi></td>
                    <td className="text-end">{numberText(shift.salesCount ?? 0)}</td>
                    <td className="whitespace-nowrap text-end font-semibold">{money(shift.salesTotalMinor ?? 0)}</td>
                    {admin && (
                      <>
                        <td className="whitespace-nowrap text-end">{shift.grossProfitMinor == null ? '—' : money(shift.grossProfitMinor)}{shift.costComplete === false && <span className="block text-[10px] text-amber-700">costed sales only</span>}</td>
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
    queryFn: () => api<ShiftSummary>(`/shifts/${shift.id}/summary`),
    retry: false,
  });
  const data = summary.data;
  const type = shiftTypeFor(shift);
  const finance = data?.finance;
  return (
    <Modal
      title={t('Shift #{number}', { number: shift.shiftNumber ?? '—' })}
      description={<span className="inline-flex flex-wrap items-center gap-2"><ShiftTypeTag type={type} /> <bdi>{shift.openUser?.displayName ?? shift.displayName}</bdi></span>}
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
                  <InfoTile label={`Gross profit${finance.costComplete ? '' : ' (costed sales)'}`} value={money(finance.grossProfitMinor ?? 0)} />
                  <InfoTile label="Expenses" value={money(finance.expensesMinor ?? 0)} />
                  <InfoTile label="Net result" value={money(finance.netOperatingMinor ?? 0)} />
                  <InfoTile label="Stock purchases (separate)" value={money(finance.purchasesMinor ?? 0)} />
                </>
              )}
            </dl>
            {admin && !finance.costComplete && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                {money(finance.uncostedRevenueMinor ?? 0)} of this shift’s sales came from products without cost data and is not counted in gross profit.
              </p>
            )}
            {admin && <p className="mt-2 text-[11px] text-cafe-muted">Gross profit = costed sales − cost of goods sold · Net result = gross profit − expenses · stock purchases are shown separately and are not subtracted.</p>}
          </section>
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
