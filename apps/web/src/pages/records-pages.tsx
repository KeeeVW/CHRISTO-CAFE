import { useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownUp, Printer, RotateCcw } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Badge, Button, Card, EmptyState, ErrorMessage, Field, Input, PageTitle, Select } from '../components/ui';
import { ReceiptDialog } from '../components/receipt-dialog';
import { ShiftReportDialog } from '../components/shift-report-dialog';
import { api, ApiError } from '../lib/api';
import { isServerReachable } from '../lib/connectivity';
import { recordReturn } from '../lib/business-actions';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { businessDate, businessDayBounds, calendarMonthToday, dateInputToday, dateTime, money, monthBounds } from '../lib/format';
import {
  localDb,
  type CatalogProduct,
  type LocalReturn,
  type LocalSale,
  type LocalShift,
  type OutboxEntry,
} from '../lib/offline-db';
import { useSync } from '../sync/sync-context';

type OutletData = {
  activeShift: {
    id: string;
    shiftName?: string;
    shiftNumber?: number;
    openedBy: string;
    closedAt: string | null;
  } | null;
};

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

type AdminReturnRecord = Omit<LocalReturn, 'returnedQuantity'> & {
  returnedQuantity: string | null;
  recordedAt: string;
  businessDate: string;
  user: { id: string; displayName: string; username: string };
  product: { id: string; name: string } | null;
  sale: { id: string; receiptNumber: number; occurredAt: string; totalMinor: number } | null;
  shift: { id: string; shiftNumber: number; shiftName: string; openedAt: string } | null;
};

type AdminReturnsResponse = {
  records: AdminReturnRecord[];
  totals: { matchingReturns: number; refundedAmountMinor: number };
  pagination: { page: number; pageSize: number; total: number };
  expenses: { supported: boolean; message: string };
};

function isValidDateValue(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).toISOString().slice(0, 10) === value;
}

function isValidMonthValue(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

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

async function loadReturns(
  userId: string,
  role: string,
  filter: SalesFilter = {},
): Promise<LocalReturn[]> {
  const local = await localDb.returns.toArray();
  const localForUser = local.filter((entry) =>
    (role === 'ADMIN' || entry.userId === userId)
    && (!filter.shiftId || entry.shiftId === filter.shiftId)
    && (!filter.from || entry.occurredAt >= filter.from)
    && (!filter.to || entry.occurredAt < filter.to),
  );
  if (!isServerReachable()) return localForUser.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  try {
    const params = new URLSearchParams();
    if (filter.shiftId) params.set('shiftId', filter.shiftId);
    if (filter.from) params.set('from', filter.from);
    if (filter.to) params.set('to', filter.to);
    const remote = await api<Array<LocalReturn & { id: string }>>(`/returns${params.size ? `?${params}` : ''}`);
    const merged = new Map<string, LocalReturn>();
    for (const entry of remote) merged.set(entry.id, { ...entry, syncState: 'SYNCED' });
    for (const entry of localForUser) merged.set(entry.id, entry);
    return [...merged.values()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  } catch (error) {
    if (!isServerReachable() || (error instanceof ApiError && error.status === 0)) return localForUser.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    throw error;
  }
}

function statusBadge(state: LocalSale['syncState']): React.ReactNode {
  if (state === 'SYNCED') return <Badge tone="success">Synced</Badge>;
  if (state === 'CONFLICT') return <Badge tone="danger">Needs attention</Badge>;
  if (state === 'SYNCING') return <Badge tone="neutral">Syncing</Badge>;
  return <Badge tone="warning">Pending</Badge>;
}

type HistoryShift = LocalShift & {
  shiftNumber?: number;
  openUser?: { displayName: string; username: string };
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
  const [local, localSales, localReturns, outbox] = await Promise.all([
    localDb.shifts.toArray(),
    localDb.sales.toArray(),
    localDb.returns.toArray(),
    localDb.outbox.toArray(),
  ]);
  const localSummary = (shift: LocalShift): HistoryShift => {
    const sales = localSales.filter((sale) => sale.shiftId === shift.id);
    const returns = localReturns.filter((record) => record.shiftId === shift.id);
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
      returnsCount: returns.length,
      returnTotalMinor: returns.reduce((total, record) => total + record.amountMinor, 0),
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
      returnsCount: number;
      returnTotalMinor: number;
      grossProfitMinor?: number | null;
      salesWithMissingCost?: number;
    }>>('/shifts');
    const remoteShifts: HistoryShift[] = remote.map((shift) => {
      const localShift = local.find((item) => item.id === shift.id);
      const unsyncedSales = localSales.filter((sale) =>
        sale.shiftId === shift.id && sale.syncState !== 'SYNCED',
      );
      const unsyncedReturns = localReturns.filter((record) =>
        record.shiftId === shift.id && record.syncState !== 'SYNCED',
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
        returnsCount: shift.returnsCount + unsyncedReturns.length,
        returnTotalMinor: shift.returnTotalMinor
          + unsyncedReturns.reduce((total, record) => total + record.amountMinor, 0),
        grossProfitMinor: unsyncedSales.length ? null : shift.grossProfitMinor,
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

export function SalesPage() {
  const { user } = useAuth();
  const { activeShift } = useOutletContext<OutletData>();
  const [scope, setScope] = useState<'current' | 'business-day' | 'shift' | 'month' | 'search'>('current');
  const [selectedShiftId, setSelectedShiftId] = useState('');
  const [selectedDate, setSelectedDate] = useState(dateInputToday());
  const [selectedMonth, setSelectedMonth] = useState(calendarMonthToday());
  const [search, setSearch] = useState('');
  const shiftsQuery = useQuery({
    queryKey: [...businessQueryKeys.salesHistoryShifts, user?.id, user?.role],
    queryFn: () => loadHistoryShifts(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const shifts = shiftsQuery.data ?? [];
  const effectiveShiftId = scope === 'current' ? activeShift?.id : selectedShiftId;
  const effectiveSearch = scope === 'search' ? search.trim() : '';
  const range = scope === 'business-day' && isValidDateValue(selectedDate)
    ? businessDayBounds(selectedDate)
    : scope === 'month' && isValidMonthValue(selectedMonth)
      ? monthBounds(`${selectedMonth}-01`)
      : null;
  const filter: SalesFilter = {
    ...(effectiveShiftId ? { shiftId: effectiveShiftId } : {}),
    ...(range ? { from: range.from, to: range.to } : {}),
    ...(effectiveSearch ? { search: effectiveSearch } : {}),
  };
  const scopeReady = scope === 'current'
    ? Boolean(activeShift?.id)
    : scope === 'shift'
      ? Boolean(selectedShiftId)
      : scope === 'business-day'
        ? Boolean(range)
        : scope === 'month'
          ? Boolean(range)
      : scope === 'search'
        ? Boolean(effectiveSearch)
          && (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(effectiveSearch)
            || Boolean(selectedShiftId))
        : true;
  const salesQuery = useQuery({
    queryKey: [...businessQueryKeys.sales, user?.id, user?.role, scope, effectiveShiftId, range?.from, range?.to, effectiveSearch],
    queryFn: () => loadSales(user!.id, user!.role, filter),
    enabled: Boolean(user) && scopeReady,
  });
  const returnsQuery = useQuery({
    queryKey: [...businessQueryKeys.salesHistoryReturns, user?.id, user?.role, scope, effectiveShiftId, range?.from, range?.to],
    queryFn: () => loadReturns(user!.id, user!.role, filter),
    enabled: Boolean(user) && scopeReady && scope !== 'search',
  });
  const [receipt, setReceipt] = useState<LocalSale | null>(null);
  const data = salesQuery.data ?? [];
  const returns = returnsQuery.data ?? [];
  const columnHelper = createColumnHelper<LocalSale>();
  const columns = useMemo(() => [
    columnHelper.accessor('occurredAt', {
      header: 'Date & time',
      cell: (info) => <span className="whitespace-nowrap">{dateTime(info.getValue())}</span>,
    }),
    columnHelper.accessor('id', {
      header: 'Receipt',
      cell: (info) => {
        const sale = info.row.original;
        const identity = sale.receiptNumber !== undefined
          ? `Shift ${sale.shiftNumber ?? '—'} · Receipt #${sale.receiptNumber}`
          : `Shift ${sale.shiftNumber ?? '—'} · Receipt #P${sale.provisionalReceiptNumber ?? 'pending'} (offline)`;
        return <span className="font-mono text-xs">{identity}</span>;
      },
    }),
    columnHelper.display({
      id: 'items',
      header: 'Items',
      cell: (info) => <span>{info.row.original.lines.reduce((sum, line) => sum + line.quantity, 0)}</span>,
    }),
    columnHelper.accessor('customerName', {
      header: 'Invoice / customer',
      cell: (info) => info.getValue()?.trim() || '—',
    }),
    columnHelper.accessor('paymentMethod', {
      header: 'Payment method',
      cell: (info) => info.getValue() === 'CASH'
        ? 'Cash'
        : info.getValue() === 'INSTAPAY'
          ? 'InstaPay'
          : 'Not recorded',
    }),
    columnHelper.accessor('totalMinor', {
      header: 'Sales total',
      cell: (info) => <span className="font-semibold">{money(info.getValue())}</span>,
    }),
    columnHelper.accessor('syncState', {
      header: 'Record status',
      cell: (info) => statusBadge(info.getValue()),
    }),
    columnHelper.display({
      id: 'actions',
      header: '',
      cell: (info) => (
        <Button variant="ghost" size="sm" onClick={() => setReceipt(info.row.original)}>
          <Printer size={14} /> Receipt
        </Button>
      ),
    }),
  ], [columnHelper]);
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div>
      <PageTitle
        eyebrow="Transaction records"
        title="Sales history"
        description="Completed sales are immutable. Filter a period or shift, then open an existing receipt to preview or reprint it."
        actions={<Badge>{data.length} receipts shown</Badge>}
      />
      <Card className="mb-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Show receipts">
            <Select aria-label="Sales history period" value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
              <option value="current">Current shift</option>
              <option value="business-day">Business day</option>
              <option value="shift">Historical shift</option>
              <option value="month">Calendar month</option>
              <option value="search">Receipt search</option>
            </Select>
          </Field>
          {scope === 'business-day' && <Field label="Business date (Cairo)">
            <Input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
          </Field>}
          {scope === 'month' && <Field label="Calendar month (Cairo)">
            <Input type="month" value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)} />
          </Field>}
          {(scope === 'shift' || scope === 'search') && <Field label="Shift context">
            <Select value={selectedShiftId} onChange={(event) => setSelectedShiftId(event.target.value)}>
              <option value="">Choose a shift</option>
              {shifts.map((shift) => (
                <option key={shift.id} value={shift.id}>
                  {shift.shiftNumber ? `Shift #${shift.shiftNumber}` : 'Offline shift'} · {shift.displayName} · {dateTime(shift.openedAt)}
                </option>
              ))}
            </Select>
          </Field>}
          {scope === 'search' && <Field label="Receipt number or sale ID">
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Receipt number or UUID" />
          </Field>}
        </div>
        <p className="mt-3 text-xs text-cafe-muted">
          {scope === 'current'
            ? activeShift
              ? `Current shift${activeShift.shiftName ? `: ${activeShift.shiftName}` : ''}${activeShift.shiftNumber ? ` · #${activeShift.shiftNumber}` : ''}`
              : 'No active shift · current totals are zero. Choose Shift History to review older receipts.'
            : scope === 'business-day'
              ? `Business day: ${selectedDate}, 08:00 to next day 08:00 Africa/Cairo`
              : scope === 'month'
                ? `Calendar month: ${selectedMonth} Africa/Cairo`
                : scope === 'shift'
                  ? 'Only records associated with the selected persistent shift are shown.'
                  : 'A receipt number must be paired with its shift. A unique sale ID can be searched without a shift.'}
        </p>
      </Card>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <HistoryTotal label="Total receipts" value={String(data.length)} />
        <HistoryTotal label="Sales total" value={money(data.reduce((sum, sale) => sum + sale.totalMinor, 0))} />
        <HistoryTotal label="Returns recorded" value={String(returns.length)} />
        <HistoryTotal label="Return total" value={money(returns.reduce((sum, item) => sum + item.amountMinor, 0))} />
      </div>
      {salesQuery.error && <div className="mb-4"><ErrorMessage>{salesQuery.error instanceof Error ? salesQuery.error.message : 'Could not load sales'}</ErrorMessage></div>}
      {returnsQuery.error && <div className="mb-4"><ErrorMessage>{returnsQuery.error instanceof Error ? returnsQuery.error.message : 'Could not load period returns'}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {data.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px] text-left text-sm">
              <thead className="bg-cafe-cream text-[10px] uppercase tracking-wide text-cafe-muted">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <th key={header.id} className="px-4 py-3 font-bold">
                        {header.isPlaceholder ? null : (
                          <button
                            className="inline-flex items-center gap-1"
                            onClick={header.column.getToggleSortingHandler()}
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            {header.column.getCanSort() && <ArrowDownUp size={11} />}
                          </button>
                        )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-cafe-sand/70">
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-cafe-cream/45">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-4 py-3.5 text-xs">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-5"><EmptyState
            title={!scopeReady && scope === 'current' ? 'No active shift' : !scopeReady ? 'Choose a filter to view sales' : 'No sales in this selection'}
            detail={!scopeReady && scope === 'current'
              ? 'The previous shift remains available in Shift History.'
              : !scopeReady
                ? 'Select the requested period, shift, or receipt search context.'
                : 'Completed sales remain available in their original shift and reporting period.'}
          /></div>
        )}
      </Card>
      {receipt && <ReceiptDialog sale={receipt} onClose={() => setReceipt(null)} />}
    </div>
  );
}

function HistoryTotal({ label, value }: { label: string; value: string }) {
  return <Card className="p-4"><p className="text-xs font-semibold text-cafe-muted">{label}</p><p className="mt-1 text-lg font-bold">{value}</p></Card>;
}

export function ReturnsPage() {
  const { user } = useAuth();
  const { activeShift } = useOutletContext<OutletData>();
  const { flush } = useSync();
  const queryClient = useQueryClient();
  const returnsQuery = useQuery({
    queryKey: [...businessQueryKeys.returns, user?.id, user?.role],
    queryFn: () => loadReturns(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const [adminFilters, setAdminFilters] = useState({
    reason: '',
    amount: '',
    minAmount: '',
    maxAmount: '',
    from: '',
    to: '',
    month: '',
    shiftId: '',
    userId: '',
    receiptNumber: '',
    saleReference: '',
    productName: '',
  });
  const [adminPage, setAdminPage] = useState(1);
  const [adminSelectedReturn, setAdminSelectedReturn] = useState<AdminReturnRecord | null>(null);
  const adminReturnsQuery = useQuery({
    queryKey: [...businessQueryKeys.returns, 'admin', adminFilters],
    queryFn: async () => {
      const params = new URLSearchParams();
      const amountMap: Array<[string, string, number]> = [
        ['amount', 'amountMinor', 100],
        ['minAmount', 'minAmountMinor', 100],
        ['maxAmount', 'maxAmountMinor', 100],
      ];
      for (const [key, parameter, divisor] of amountMap) {
        const value = Number(adminFilters[key as keyof typeof adminFilters]);
        if (adminFilters[key as keyof typeof adminFilters] && Number.isFinite(value) && value >= 0) params.set(parameter, String(Math.round(value * divisor)));
      }
      for (const key of ['reason', 'from', 'to', 'month', 'shiftId', 'userId', 'receiptNumber', 'saleReference', 'productName'] as const) {
        if (adminFilters[key]) params.set(key, adminFilters[key]);
      }
      params.set('page', String(adminPage));
      params.set('pageSize', '25');
      return api<AdminReturnsResponse>(`/admin/returns?${params}`);
    },
    enabled: user?.role === 'ADMIN',
  });
  const salesQuery = useQuery({
    queryKey: [...businessQueryKeys.sales, user?.id, user?.role],
    queryFn: () => loadSales(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const catalogQuery = useQuery({
    queryKey: businessQueryKeys.catalog,
    queryFn: async () => {
      if (!isServerReachable()) return localDb.catalog.toArray();
      try {
        const products = await api<CatalogProduct[]>('/catalog');
        await localDb.catalog.clear();
        await localDb.catalog.bulkPut(products);
        return products;
      } catch (error) {
        if (!isServerReachable()) return localDb.catalog.toArray();
        throw error;
      }
    },
    enabled: Boolean(user),
  });
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [saleId, setSaleId] = useState('');
  const [productId, setProductId] = useState('');
  const [saleLineId, setSaleLineId] = useState('');
  const [returnedQuantity, setReturnedQuantity] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const sales = salesQuery.data ?? [];
  const selectedSale = sales.find((sale) => sale.id === saleId);
  const candidateProducts = selectedSale
    ? selectedSale.lines.map((line) => ({ id: line.productId, name: line.productName }))
    : catalogQuery.data?.map((product) => ({ id: product.id, name: product.name })) ?? [];
  const adminFilterReset = () => {
    setAdminPage(1);
    setAdminFilters({
      reason: '', amount: '', minAmount: '', maxAmount: '', from: '', to: '', month: '',
      shiftId: '', userId: '', receiptNumber: '', saleReference: '', productName: '',
    });
  };

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSaved(false);
    setError(null);
    const match = amount.trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!match) {
      setError('Enter an amount in EGP with up to two decimal places.');
      return;
    }
    const amountMinor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 1) {
      setError('Return amount must be greater than EGP 0.00.');
      return;
    }
    if (!reason.trim()) {
      setError('Provide a reason for the return record.');
      return;
    }
    if (saleId && (!saleLineId || !returnedQuantity || Number(returnedQuantity) <= 0)) {
      setError('Sale-linked returns require a sale line and a positive returned quantity.');
      return;
    }
    if (!user || (user.role !== 'CASHIER' && user.role !== 'ADMIN')) {
      setError('Only administrators and cashiers can record a return.');
      return;
    }
    try {
      await recordReturn(user, {
        amountMinor,
        reason,
        saleId: saleId || null,
        saleLineId: saleLineId || null,
        productId: productId || null,
        returnedQuantity: saleId ? Number(returnedQuantity) : null,
        shiftId: activeShift?.openedBy === user.id && !activeShift.closedAt ? activeShift.id : null,
      });
      setAmount('');
      setReason('');
      setSaleId('');
      setSaleLineId('');
      setProductId('');
      setReturnedQuantity('');
      setSaved(true);
      await refreshBusinessData(queryClient, 'return');
      await flush();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save return record');
    }
  }

  return (
    <div>
      <PageTitle
        eyebrow="Separate records"
        title="Returns"
        description="Record money given back as a separate, auditable entry. Return records never edit or delete the original sale."
        actions={<Badge tone="warning">Not included in gross sales</Badge>}
      />
      <div className="grid gap-5 xl:grid-cols-[380px_1fr]">
        <Card className="h-fit p-5">
          <div className="mb-5 flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-cafe-cream text-cafe-copper"><RotateCcw size={19} /></div>
            <div>
              <h2 className="font-display text-lg font-semibold">Record a return</h2>
              <p className="text-xs text-cafe-muted">This does not change the sale or stock.</p>
            </div>
          </div>
          <form className="space-y-4" onSubmit={(event) => void submit(event)}>
            <Field label="Amount returned (EGP)">
              <Input inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} />
            </Field>
            <Field label="Related sale (optional)">
              <Select value={saleId} onChange={(event) => { setSaleId(event.target.value); setSaleLineId(''); setProductId(''); }}>
                <option value="">No sale reference</option>
                {sales.map((sale) => (
                  <option key={sale.id} value={sale.id}>
                    {dateTime(sale.occurredAt)} · {money(sale.totalMinor)} · {sale.id.slice(0, 8)}
                  </option>
                ))}
              </Select>
            </Field>
            {selectedSale && <Field label="Sale line and quantity returned">
              <Select value={saleLineId} onChange={(event) => {
                const line = selectedSale.lines.find((candidate) => candidate.id === event.target.value);
                setSaleLineId(event.target.value);
                setProductId(line?.productId ?? '');
              }}>
                <option value="">Select the sold line</option>
                {selectedSale.lines.filter((line) => line.id).map((line) => <option key={line.id} value={line.id}>{line.productName} · {line.quantity} × {money(line.unitPriceMinor)}</option>)}
              </Select>
              {selectedSale.lines.some((line) => !line.id) && <p className="mt-1 text-xs text-cafe-muted">This sale has not reached the local server yet. Its lines can be selected once it has synced.</p>}
              <Input className="mt-2" inputMode="decimal" placeholder="Quantity returned" value={returnedQuantity} onChange={(event) => setReturnedQuantity(event.target.value)} />
            </Field>}
            <Field label="Related product (optional)">
              <Select value={productId} onChange={(event) => setProductId(event.target.value)}>
                <option value="">No product reference</option>
                {candidateProducts.map((product, index) => (
                  <option key={`${product.id}-${index}`} value={product.id}>{product.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Reason">
              <textarea
                className="min-h-24 w-full rounded-xl border-cafe-sand text-sm focus:border-cafe-leaf focus:ring-cafe-leaf"
                placeholder="Briefly explain the return"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
              />
            </Field>
            {error && <ErrorMessage>{error}</ErrorMessage>}
            {saved && <div className="rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-800">Return record saved.</div>}
            <Button type="submit" className="w-full">Save return record</Button>
          </form>
        </Card>

        {user?.role === 'ADMIN' ? (
          <Card className="overflow-hidden">
            <div className="border-b border-cafe-sand px-5 py-4">
              <div className="flex items-center justify-between gap-3">
                <div><h2 className="font-display text-lg font-semibold">Admin return records</h2><p className="mt-1 text-xs text-cafe-muted">Database-filtered totals; dates use the Africa/Cairo business-day boundary.</p></div>
                <Button size="sm" variant="ghost" onClick={adminFilterReset}><RotateCcw size={14} /> Reset filters</Button>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Reason"><Input value={adminFilters.reason} onChange={(e) => setAdminFilters({ ...adminFilters, reason: e.target.value })} placeholder="Search reason" /></Field>
                <Field label="Product"><Input value={adminFilters.productName} onChange={(e) => setAdminFilters({ ...adminFilters, productName: e.target.value })} placeholder="Product name" /></Field>
                <Field label="Exact amount (EGP)"><Input type="number" min="0" step="0.01" value={adminFilters.amount} onChange={(e) => setAdminFilters({ ...adminFilters, amount: e.target.value })} /></Field>
                <Field label="Receipt number"><Input type="number" min="1" value={adminFilters.receiptNumber} onChange={(e) => setAdminFilters({ ...adminFilters, receiptNumber: e.target.value })} /></Field>
                <Field label="Minimum amount (EGP)"><Input type="number" min="0" step="0.01" value={adminFilters.minAmount} onChange={(e) => setAdminFilters({ ...adminFilters, minAmount: e.target.value })} /></Field>
                <Field label="Maximum amount (EGP)"><Input type="number" min="0" step="0.01" value={adminFilters.maxAmount} onChange={(e) => setAdminFilters({ ...adminFilters, maxAmount: e.target.value })} /></Field>
                <Field label="Business date from"><Input type="date" value={adminFilters.from} onChange={(e) => setAdminFilters({ ...adminFilters, from: e.target.value })} /></Field>
                <Field label="Business date to"><Input type="date" value={adminFilters.to} onChange={(e) => setAdminFilters({ ...adminFilters, to: e.target.value })} /></Field>
                <Field label="Calendar month"><Input type="month" value={adminFilters.month} onChange={(e) => setAdminFilters({ ...adminFilters, month: e.target.value })} /></Field>
                <Field label="Shift ID"><Input value={adminFilters.shiftId} onChange={(e) => setAdminFilters({ ...adminFilters, shiftId: e.target.value })} placeholder="UUID" /></Field>
                <Field label="Cashier user ID"><Input value={adminFilters.userId} onChange={(e) => setAdminFilters({ ...adminFilters, userId: e.target.value })} placeholder="UUID" /></Field>
                <Field label="Sale reference"><Input value={adminFilters.saleReference} onChange={(e) => setAdminFilters({ ...adminFilters, saleReference: e.target.value })} placeholder="Sale UUID" /></Field>
              </div>
            </div>
            <div className="grid gap-3 border-b border-cafe-sand bg-cafe-cream/50 p-4 sm:grid-cols-2">
              <HistoryTotal label="Matching returns" value={String(adminReturnsQuery.data?.totals.matchingReturns ?? 0)} />
              <HistoryTotal label="Total refunded" value={money(adminReturnsQuery.data?.totals.refundedAmountMinor ?? 0)} />
            </div>
            <div className="overflow-x-auto">
              {adminReturnsQuery.isError ? <div className="p-5"><ErrorMessage>{adminReturnsQuery.error instanceof Error ? adminReturnsQuery.error.message : 'Could not load return records'}</ErrorMessage></div> : adminReturnsQuery.isLoading ? <p className="p-5 text-sm text-cafe-muted">Loading return records…</p> : adminReturnsQuery.data?.records.length ? (
                <table className="w-full min-w-[1100px] text-left text-xs">
                  <thead className="bg-cafe-cream text-[10px] uppercase tracking-wide text-cafe-muted"><tr><th className="px-4 py-3">Return</th><th className="px-4 py-3">Receipt / sale</th><th className="px-4 py-3">Product</th><th className="px-4 py-3">Amount / reason</th><th className="px-4 py-3">Cashier</th><th className="px-4 py-3">Shift / business date</th></tr></thead>
                  <tbody className="divide-y divide-cafe-sand/70">{adminReturnsQuery.data.records.map((item) => <tr key={item.id} className="cursor-pointer hover:bg-cafe-cream/60" onClick={() => setAdminSelectedReturn(item)}><td className="px-4 py-3 whitespace-nowrap">{dateTime(item.occurredAt)}<span className="block font-mono text-[10px]">{item.id.slice(0, 8)}</span></td><td className="px-4 py-3">{item.sale ? `#${item.sale.receiptNumber}` : '—'}<span className="block font-mono text-[10px]">{item.sale?.id.slice(0, 8) ?? 'No sale reference'}</span></td><td className="px-4 py-3">{item.product?.name ?? '—'}</td><td className="px-4 py-3"><strong>{money(item.amountMinor)}</strong><span className="block max-w-[220px]">{item.reason}</span></td><td className="px-4 py-3">{item.user.displayName}<span className="block text-cafe-muted">@{item.user.username}</span></td><td className="px-4 py-3">{item.shift ? `#${item.shift.shiftNumber} · ${item.shift.shiftName}` : 'No shift'}<span className="block">{item.businessDate} · <Badge tone="success">Recorded</Badge></span></td></tr>)}</tbody>
                </table>
              ) : <div className="p-5"><EmptyState title="No matching return records" detail="Reset filters or broaden the amount, date, cashier, receipt, product, or reason criteria." /></div>}
            </div>
            {adminReturnsQuery.data && adminReturnsQuery.data.pagination.total > 0 && <div className="flex items-center justify-between border-t border-cafe-sand px-5 py-3 text-xs text-cafe-muted">
              <span>Page {adminReturnsQuery.data.pagination.page} of {Math.ceil(adminReturnsQuery.data.pagination.total / adminReturnsQuery.data.pagination.pageSize)}</span>
              <div className="flex gap-2"><Button size="sm" variant="secondary" disabled={adminPage <= 1} onClick={() => setAdminPage((page) => page - 1)}>Previous</Button><Button size="sm" variant="secondary" disabled={adminPage >= Math.ceil(adminReturnsQuery.data.pagination.total / adminReturnsQuery.data.pagination.pageSize)} onClick={() => setAdminPage((page) => page + 1)}>Next</Button></div>
            </div>}
            {adminSelectedReturn && <div className="border-t border-cafe-sand bg-cafe-cream/40 p-5"><div className="flex items-center justify-between"><h3 className="font-semibold">Return details</h3><Button size="sm" variant="ghost" onClick={() => setAdminSelectedReturn(null)}>Close</Button></div><dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-xs text-cafe-muted">Return ID</dt><dd className="font-mono">{adminSelectedReturn.id}</dd></div><div><dt className="text-xs text-cafe-muted">Recorded</dt><dd>{dateTime(adminSelectedReturn.recordedAt)}</dd></div><div><dt className="text-xs text-cafe-muted">Reason</dt><dd>{adminSelectedReturn.reason}</dd></div><div><dt className="text-xs text-cafe-muted">Refund</dt><dd>{money(adminSelectedReturn.amountMinor)}</dd></div><div><dt className="text-xs text-cafe-muted">Receipt / sale</dt><dd>{adminSelectedReturn.sale ? `#${adminSelectedReturn.sale.receiptNumber} · ${adminSelectedReturn.sale.id}` : 'Not linked'}</dd></div><div><dt className="text-xs text-cafe-muted">Cashier</dt><dd>{adminSelectedReturn.user.displayName} (@{adminSelectedReturn.user.username})</dd></div><div><dt className="text-xs text-cafe-muted">Business date</dt><dd>{adminSelectedReturn.businessDate}</dd></div><div><dt className="text-xs text-cafe-muted">Product / quantity</dt><dd>{adminSelectedReturn.product?.name ?? 'Product-level detail unavailable'} · {adminSelectedReturn.returnedQuantity ?? 'quantity unavailable for this legacy record'}</dd></div></dl></div>}
          </Card>
        ) : <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-cafe-sand px-5 py-4">
            <div>
              <h2 className="font-display text-lg font-semibold">Recorded returns</h2>
              <p className="mt-1 text-xs text-cafe-muted">Kept separate from sales totals</p>
            </div>
            <Badge>{returnsQuery.data?.length ?? 0} records</Badge>
          </div>
          <div className="overflow-x-auto">
            {returnsQuery.data?.length ? (
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="bg-cafe-cream text-[10px] uppercase tracking-wide text-cafe-muted">
                  <tr><th className="px-4 py-3">Recorded</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3">Reference</th><th className="px-4 py-3">Status</th></tr>
                </thead>
                <tbody className="divide-y divide-cafe-sand/70">
                  {returnsQuery.data.map((item) => (
                    <tr key={item.id}>
                      <td className="whitespace-nowrap px-4 py-3">{dateTime(item.occurredAt)}</td>
                      <td className="px-4 py-3 font-semibold">{money(item.amountMinor)}</td>
                      <td className="max-w-[240px] px-4 py-3">{item.reason}</td>
                      <td className="px-4 py-3 font-mono">{item.saleId?.slice(0, 8) ?? item.productId?.slice(0, 8) ?? '—'}</td>
                      <td className="px-4 py-3">{statusBadge(item.syncState)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-5"><EmptyState title="No return records" detail="Returns appear here as separate records and do not alter completed sales." /></div>
            )}
          </div>
        </Card>}
      </div>
    </div>
  );
}

export function ShiftsPage() {
  const { user } = useAuth();
  const [reportShift, setReportShift] = useState<HistoryShift | null>(null);
  const [search, setSearch] = useState('');
  const shiftsQuery = useQuery({
    queryKey: [...businessQueryKeys.shifts, user?.id, user?.role],
    queryFn: () => loadHistoryShifts(user!.id, user!.role),
    enabled: Boolean(user),
  });
  const rows = shiftsQuery.data ?? [];
  const visibleRows = rows.filter((shift) => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return true;
    return [
      String(shift.shiftNumber ?? ''),
      shift.displayName,
      shift.username ?? shift.openUser?.username ?? '',
      shift.openUser?.displayName ?? '',
      businessDate(shift.openedAt),
      shift.openedAt,
    ].some((value) => value.toLocaleLowerCase().includes(query));
  });

  return (
    <div>
      <PageTitle eyebrow="Work sessions" title="Shift history" description="Search historical shifts, review cashier activity and totals, or print the selected shift report." actions={<Badge>{visibleRows.length} of {rows.length} shifts</Badge>} />
      <Card className="mb-4 p-4">
        <Field label="Search shifts by number, cashier, business date, or timestamp">
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Shift number, cashier, YYYY-MM-DD" />
        </Field>
      </Card>
      {shiftsQuery.error && <div className="mb-4"><ErrorMessage>{shiftsQuery.error instanceof Error ? shiftsQuery.error.message : 'Could not load shift history'}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {visibleRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] text-left text-sm">
              <thead className="bg-cafe-cream text-[10px] uppercase tracking-wide text-cafe-muted">
                <tr>
                  <th className="px-4 py-3">Shift</th>
                  <th className="px-4 py-3">Cashier</th>
                  <th className="px-4 py-3">Business date</th>
                  <th className="px-4 py-3">Opened / closed</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Sales</th>
                  <th className="px-4 py-3">Returns</th>
                  {user?.role === 'ADMIN' && <th className="px-4 py-3">Gross profit</th>}
                  <th className="px-4 py-3">Sync</th>
                  <th className="px-4 py-3">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cafe-sand/70">
                {visibleRows.map((shift) => (
                  <tr key={shift.id}>
                    <td className="px-4 py-3 font-semibold">{shift.shiftNumber ? `Shift #${shift.shiftNumber}` : 'Shift'} · {shift.displayName}</td>
                    <td className="px-4 py-3">{shift.openUser?.displayName ?? shift.displayName}<span className="block text-xs text-cafe-muted">{shift.openUser?.username ?? shift.username}</span></td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs">{businessDate(shift.openedAt)}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs">{dateTime(shift.openedAt)}<span className="block">{shift.closedAt ? dateTime(shift.closedAt) : <Badge tone="success">Active</Badge>}</span></td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs">{formatShiftDuration(shift.openedAt, shift.closedAt)}</td>
                    <td className="px-4 py-3 text-xs">{shift.salesCount ?? 0}<span className="block font-semibold">{money(shift.salesTotalMinor ?? 0)}</span></td>
                    <td className="px-4 py-3 text-xs">{shift.returnsCount ?? 0}<span className="block font-semibold">{money(shift.returnTotalMinor ?? 0)}</span></td>
                    {user?.role === 'ADMIN' && <td className="px-4 py-3 text-xs">{shift.grossProfitMinor == null ? 'Unavailable' : money(shift.grossProfitMinor)}</td>}
                    <td className="px-4 py-3">{shift.pendingRecordCount
                      ? <Badge tone="warning">{shift.pendingRecordCount} pending</Badge>
                      : statusBadge(shift.syncState)}</td>
                    <td className="px-4 py-3">
                      <Button variant="secondary" size="sm" onClick={() => setReportShift(shift)}>
                        <Printer size={14} /> Print report
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="p-5"><EmptyState title={rows.length ? 'No matching shifts' : 'No shifts recorded'} detail={rows.length ? 'Try a different shift number, cashier, date, or timestamp.' : 'A shift is created when a cashier opens one from the Point of Sale.'} /></div>}
      </Card>
      {reportShift && user && (
        <ShiftReportDialog
          shift={reportShift}
          currentUser={user}
          onClose={() => setReportShift(null)}
        />
      )}
    </div>
  );
}

function formatShiftDuration(openedAt: string, closedAt: string | null): string {
  const duration = Math.max(0, (closedAt ? new Date(closedAt) : new Date()).getTime() - new Date(openedAt).getTime());
  const minutes = Math.floor(duration / 60_000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
