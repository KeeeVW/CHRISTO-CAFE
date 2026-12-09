import { useQuery } from '@tanstack/react-query';
import { Printer, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { isServerReachable } from '../lib/connectivity';
import { businessDate, dateTime, money } from '../lib/format';
import { businessQueryKeys } from '../lib/business-query-cache';
import { localDb, type LocalShift } from '../lib/offline-db';
import type { SyncEvent } from '@christo-cafe/contracts';
import { Button, Card, ErrorMessage } from './ui';

type ShiftReportData = {
  id: string;
  shiftNumber?: number;
  shiftName: string;
  openedAt: string;
  closedAt: string | null;
  openingCashMinor: number;
  cashier: { id: string; username: string; displayName: string };
  salesCount: number;
  saleIds?: string[];
  grossRevenueMinor: number;
  returnsCount: number;
  returnIds?: string[];
  returnsAmountMinor: number;
  grossProfitMinor: number | null;
  grossProfitUnavailableReason?: string;
  salesWithMissingCost: number | null;
  pendingRecordCount: number;
  offline: boolean;
};

type LocalShiftDetails = LocalShift & { shiftNumber?: number };

function eventMatchesShift(event: SyncEvent, shiftId: string): boolean {
  if (event.type === 'SALE') return event.payload.shiftId === shiftId;
  if (event.type === 'RETURN') return event.payload.shiftId === shiftId;
  return event.payload.id === shiftId;
}

async function loadShiftReport(
  shift: LocalShiftDetails,
  currentUser: { id: string; username: string; displayName: string; role: 'ADMIN' | 'CASHIER' },
): Promise<ShiftReportData> {
  const localShift = await localDb.shifts.get(shift.id);
  const [localSales, localReturns, outbox, cachedUser] = await Promise.all([
    localDb.sales.where('shiftId').equals(shift.id).toArray(),
    localDb.returns.toArray().then((records) => records.filter((record) => record.shiftId === shift.id)),
    localDb.outbox.toArray(),
    localDb.offlineUsers.get(shift.userId),
  ]);
  const pendingSales = localSales.filter((sale) => sale.syncState !== 'SYNCED');
  const pendingReturns = localReturns.filter((record) => record.syncState !== 'SYNCED');
  const pendingRecordCount = outbox.filter((entry) =>
    entry.state !== 'SYNCED' && eventMatchesShift(entry.event, shift.id),
  ).length;
  const cashier = {
    id: shift.userId,
    username: cachedUser?.username ?? localShift?.username
      ?? (currentUser.id === shift.userId ? currentUser.username : ''),
    displayName: cachedUser?.displayName ?? (currentUser.id === shift.userId ? currentUser.displayName : shift.displayName),
  };

  if (isServerReachable()) {
    try {
      const report = await api<Omit<ShiftReportData, 'pendingRecordCount' | 'offline'>>(
        `/shifts/${encodeURIComponent(shift.id)}/report`,
      );
      const storedSaleIds = new Set(report.saleIds ?? []);
      const storedReturnIds = new Set(report.returnIds ?? []);
      const notYetStoredSales = pendingSales.filter((sale) => !storedSaleIds.has(sale.id));
      const notYetStoredReturns = pendingReturns.filter((record) => !storedReturnIds.has(record.id));
      return {
        ...report,
        salesCount: report.salesCount + notYetStoredSales.length,
        grossRevenueMinor: report.grossRevenueMinor
          + notYetStoredSales.reduce((total, sale) => total + sale.totalMinor, 0),
        returnsCount: report.returnsCount + notYetStoredReturns.length,
        returnsAmountMinor: report.returnsAmountMinor
          + notYetStoredReturns.reduce((total, record) => total + record.amountMinor, 0),
        grossProfitMinor: notYetStoredSales.length ? null : report.grossProfitMinor,
        grossProfitUnavailableReason: notYetStoredSales.length
          ? 'Pending sales do not have synchronized inventory costs yet'
          : report.grossProfitMinor == null
            ? report.salesWithMissingCost
              ? 'Inventory cost data is incomplete'
              : currentUser.role !== 'ADMIN'
                ? 'Available to administrators only'
                : 'Inventory cost data is unavailable'
            : undefined,
        salesWithMissingCost: report.salesWithMissingCost == null
          ? null
          : report.salesWithMissingCost + notYetStoredSales.length,
        pendingRecordCount,
        offline: false,
      };
    } catch (error) {
      if (error instanceof ApiError && error.status !== 0 && !(error.status === 404 && pendingRecordCount > 0)) {
        throw error;
      }
    }
  }

  if (!localShift) throw new Error('This shift is not available in the saved offline data.');
  const sales = localSales;
  const returns = localReturns;
  return {
    id: shift.id,
    shiftNumber: shift.shiftNumber ?? localShift.shiftNumber,
    shiftName: shift.displayName,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
    openingCashMinor: shift.openingCashMinor ?? localShift?.openingCashMinor ?? 0,
    cashier,
    salesCount: sales.length,
    grossRevenueMinor: sales.reduce((total, sale) => total + sale.totalMinor, 0),
    returnsCount: returns.length,
    returnsAmountMinor: returns.reduce((total, record) => total + record.amountMinor, 0),
    grossProfitMinor: null,
    grossProfitUnavailableReason: 'Unavailable while offline',
    salesWithMissingCost: null,
    pendingRecordCount,
    offline: true,
  };
}

function shiftDuration(openedAt: string, closedAt: string | null): string {
  const end = closedAt ? new Date(closedAt) : new Date();
  const minutes = Math.max(0, Math.floor((end.getTime() - new Date(openedAt).getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return hours ? `${hours}h ${remainingMinutes}m` : `${remainingMinutes}m`;
}

export function ShiftReportDialog({
  shift,
  currentUser,
  onClose,
}: {
  shift: LocalShiftDetails;
  currentUser: { id: string; username: string; displayName: string; role: 'ADMIN' | 'CASHIER' };
  onClose: () => void;
}) {
  const report = useQuery({
    queryKey: [...businessQueryKeys.shiftReport, shift.id],
    queryFn: () => loadShiftReport(shift, currentUser),
  });
  const data = report.data;

  return (
    <div className="shift-report-overlay fixed inset-0 z-50 overflow-y-auto bg-black/40 p-4">
      <div className="mx-auto flex min-h-full max-w-3xl items-center justify-center">
        <Card className="no-print w-full p-5">
          <div className="mb-5 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-cafe-copper">Shift history</p>
              <h2 className="mt-1 font-display text-2xl font-semibold">Shift report</h2>
              <p className="mt-1 text-sm text-cafe-muted">This report is for the selected historical shift.</p>
            </div>
            <button type="button" aria-label="Close shift report" onClick={onClose} className="rounded-lg p-2 text-cafe-muted hover:bg-cafe-cream"><X size={18} /></button>
          </div>
          {report.isLoading && <p className="py-8 text-sm text-cafe-muted">Loading shift totals…</p>}
          {report.error && <ErrorMessage>{report.error instanceof Error ? report.error.message : 'Could not load this shift report.'}</ErrorMessage>}
          {data && (
            <>
              <div className="mb-4 grid gap-3 sm:grid-cols-2">
                <Info label="Shift" value={`${data.shiftNumber ? `#${data.shiftNumber} · ` : ''}${data.shiftName}`} />
                <Info label="Business date (Cairo)" value={businessDate(data.openedAt)} />
                <Info label="Cashier / account" value={`${data.cashier.displayName}${data.cashier.username ? ` (${data.cashier.username})` : ''}`} />
                <Info label="Duration" value={shiftDuration(data.openedAt, data.closedAt)} />
                <Info label="Opened" value={dateTime(data.openedAt)} />
                <Info label="Closed" value={data.closedAt ? dateTime(data.closedAt) : 'Still open'} />
                <Info label="Opening cash" value={money(data.openingCashMinor)} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Info label="Completed receipts" value={String(data.salesCount)} />
                <Info label="Sales total" value={money(data.grossRevenueMinor)} />
                <Info label="Returns" value={`${data.returnsCount} · ${money(data.returnsAmountMinor)}`} />
                <Info
                  label="Gross profit"
                  value={data.grossProfitMinor == null
                    ? data.grossProfitUnavailableReason ?? 'Unavailable'
                    : money(data.grossProfitMinor)}
                />
                <Info
                  label="Synchronization"
                  value={data.pendingRecordCount
                    ? `${data.pendingRecordCount} record${data.pendingRecordCount === 1 ? '' : 's'} pending synchronization`
                    : data.offline ? 'Offline · saved records shown' : 'All available records synchronized'}
                />
              </div>
              {data.offline && <p className="mt-3 text-xs text-cafe-muted">Offline report totals use locally available records. Inventory-cost profit is unavailable offline.</p>}
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="secondary" onClick={onClose}>Close</Button>
                <Button onClick={() => window.print()}><Printer size={15} /> Print Shift Report</Button>
              </div>
            </>
          )}
        </Card>

        {data && (
          <article id="shift-report-print" className="shift-report-print">
            <header className="shift-report-heading">
              <p className="shift-report-brand">CHRISTO CAFE</p>
              <h1>Shift Report</h1>
              <p>{data.shiftNumber ? `Shift #${data.shiftNumber} · ` : ''}{data.shiftName}</p>
            </header>
            <section className="shift-report-grid">
              <Info label="Business date (Africa/Cairo)" value={businessDate(data.openedAt)} />
              <Info label="Cashier / account" value={`${data.cashier.displayName}${data.cashier.username ? ` (${data.cashier.username})` : ''}`} />
              <Info label="Opened" value={dateTime(data.openedAt)} />
              <Info label="Closed" value={data.closedAt ? dateTime(data.closedAt) : 'Still open'} />
              <Info label="Duration" value={shiftDuration(data.openedAt, data.closedAt)} />
              <Info label="Opening cash" value={money(data.openingCashMinor)} />
            </section>
            <h2>Shift totals</h2>
            <table>
              <tbody>
                <tr><th>Completed receipts</th><td>{data.salesCount}</td></tr>
                <tr><th>Sales total</th><td>{money(data.grossRevenueMinor)}</td></tr>
                <tr><th>Return count</th><td>{data.returnsCount}</td></tr>
                <tr><th>Return total</th><td>{money(data.returnsAmountMinor)}</td></tr>
                <tr><th>Gross profit</th><td>{data.grossProfitMinor == null
                  ? data.grossProfitUnavailableReason ?? 'Unavailable'
                  : money(data.grossProfitMinor)}</td></tr>
                <tr><th>Synchronization</th><td>{data.pendingRecordCount
                  ? `${data.pendingRecordCount} record(s) pending`
                  : data.offline ? 'Offline · locally available records' : 'No records pending'}</td></tr>
              </tbody>
            </table>
            <footer>Generated {new Intl.DateTimeFormat('en-EG', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }).format(new Date())} · CHRISTO CAFE</footer>
          </article>
        )}
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-cafe-cream/70 p-3">
      <p className="text-[10px] font-bold uppercase tracking-wide text-cafe-muted">{label}</p>
      <p className="mt-1 break-words text-sm font-semibold text-cafe-ink">{value}</p>
    </div>
  );
}
