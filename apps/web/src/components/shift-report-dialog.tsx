import { useQuery } from '@tanstack/react-query';
import { Printer, X } from 'lucide-react';
import { api } from '../lib/api';
import { businessDate, dateTime, money, numberText } from '../lib/format';
import { t, tError } from '../lib/i18n';
import type { ShiftSummary } from '../lib/analytics';
import { businessQueryKeys } from '../lib/business-query-cache';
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
  grossRevenueMinor: number;
  expensesCount?: number;
  expensesMinor?: number;
  grossProfitMinor: number | null;
  salesWithMissingCost: number | null;
};

/** The shift a report is opened for; only its id is needed, the rest comes from the server. */
export type ShiftReportTarget = { id: string };

function shiftDuration(openedAt: string, closedAt: string | null): string {
  const end = closedAt ? new Date(closedAt) : new Date();
  const minutes = Math.max(0, Math.floor((end.getTime() - new Date(openedAt).getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return t('{hours}h {minutes}m', { hours: numberText(hours), minutes: numberText(remainingMinutes) });
}

export function ShiftReportDialog({
  shift,
  currentUser,
  onClose,
}: {
  shift: ShiftReportTarget;
  currentUser: { id: string; username: string; displayName: string; role: 'ADMIN' | 'CASHIER' };
  onClose: () => void;
}) {
  const admin = currentUser.role === 'ADMIN';
  const report = useQuery({
    queryKey: [...businessQueryKeys.shiftReport, shift.id],
    queryFn: () => api<ShiftReportData>(`/shifts/${encodeURIComponent(shift.id)}/report`),
  });
  // The drawer check for everyone; administrators also get the finance figures of Shift history.
  const summary = useQuery({
    queryKey: [...businessQueryKeys.shiftSummary, shift.id],
    queryFn: () => api<ShiftSummary>(`/shifts/${encodeURIComponent(shift.id)}/summary`),
    retry: false,
  });
  const data = report.data;
  const finance = admin ? summary.data?.finance : undefined;
  const cash = summary.data?.cash;
  const cashierLabel = data ? `${data.cashier.displayName}${data.cashier.username ? ` (${data.cashier.username})` : ''}` : '';
  const shiftLabel = data ? `${data.shiftNumber ? `${t('Shift #{number}', { number: data.shiftNumber })} · ` : ''}${data.shiftName}` : '';
  const profitText = finance
    ? money(finance.grossProfitMinor ?? 0)
    : data?.grossProfitMinor == null
      ? t('Unavailable')
      : money(data.grossProfitMinor);
  const rows: Array<[string, string]> = data ? [
    [t('Completed receipts'), numberText(data.salesCount)],
    [t('Sales total'), money(data.grossRevenueMinor)],
    ...(admin ? [
      ...(finance ? [['Cost of goods sold', money(finance.cogsMinor ?? 0)] as [string, string]] : []),
      ['Gross profit', profitText] as [string, string],
      ['Expenses', `${numberText(data.expensesCount ?? 0)} · ${money(finance?.expensesMinor ?? data.expensesMinor ?? 0)}`] as [string, string],
      ...(finance ? [['Net result (gross profit − expenses)', money(finance.netOperatingMinor ?? 0)] as [string, string]] : []),
    ] : []),
    ...(cash ? [
      [t('Cash sales'), money(cash.cashSalesMinor)] as [string, string],
      [t('Expected cash before expenses'), money(cash.expectedCashBeforeExpensesMinor)] as [string, string],
      [t('Cash expenses from the drawer'), money(cash.cashExpensesMinor)] as [string, string],
      [t('Expected cash in the drawer'), money(cash.expectedCashAfterExpensesMinor)] as [string, string],
      [t('InstaPay sales'), money(cash.instapaySalesMinor)] as [string, string],
      [t('Expected InstaPay'), money(cash.expectedInstapayMinor)] as [string, string],
    ] : []),
  ] : [];

  return (
    <div className="shift-report-overlay fixed inset-0 z-50 overflow-y-auto bg-black/40 p-4">
      <div className="mx-auto flex min-h-full max-w-3xl items-center justify-center">
        <Card className="no-print w-full p-5">
          <div className="mb-5 flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-cafe-copper">{t('Shift history')}</p>
              <h2 className="mt-1 font-display text-2xl font-semibold">{t('Shift report')}</h2>
              <p className="mt-1 text-sm text-cafe-muted">{t('This report is for the selected shift.')}</p>
            </div>
            <button type="button" aria-label={t('Close')} onClick={onClose} className="rounded-lg p-2 text-cafe-muted hover:bg-cafe-cream"><X size={18} /></button>
          </div>
          {report.isLoading && <p className="py-8 text-sm text-cafe-muted">{t('Loading…')}</p>}
          {report.error && <ErrorMessage>{tError(report.error instanceof Error ? report.error.message : 'Could not load this shift report.')}</ErrorMessage>}
          {data && (
            <>
              <div className="mb-4 grid gap-3 sm:grid-cols-2">
                <Info label={t('Shift')} value={shiftLabel} />
                <Info label={t('Business date')} value={businessDate(data.openedAt)} />
                <Info label={t('Cashier')} value={cashierLabel} />
                <Info label={t('Duration')} value={shiftDuration(data.openedAt, data.closedAt)} />
                <Info label={t('Opened')} value={dateTime(data.openedAt)} />
                <Info label={t('Closed')} value={data.closedAt ? dateTime(data.closedAt) : t('Still open')} />
                <Info label={t('Opening cash')} value={money(data.openingCashMinor)} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {rows.map(([label, value]) => <Info key={label} label={label} value={value} />)}
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="secondary" onClick={onClose}>{t('Close')}</Button>
                <Button onClick={() => window.print()}><Printer size={15} /> {t('Print report')}</Button>
              </div>
            </>
          )}
        </Card>

        {data && (
          <article id="shift-report-print" className="shift-report-print">
            <header className="shift-report-heading">
              <p className="shift-report-brand">CHRISTO CAFE</p>
              <h1>{t('Shift report')}</h1>
              <p>{shiftLabel}</p>
            </header>
            <section className="shift-report-grid">
              <Info label={t('Business date')} value={businessDate(data.openedAt)} />
              <Info label={t('Cashier')} value={cashierLabel} />
              <Info label={t('Opened')} value={dateTime(data.openedAt)} />
              <Info label={t('Closed')} value={data.closedAt ? dateTime(data.closedAt) : t('Still open')} />
              <Info label={t('Duration')} value={shiftDuration(data.openedAt, data.closedAt)} />
              <Info label={t('Opening cash')} value={money(data.openingCashMinor)} />
            </section>
            <h2>{t('Shift totals')}</h2>
            <table>
              <tbody>
                {rows.map(([label, value]) => <tr key={label}><th>{label}</th><td>{value}</td></tr>)}
              </tbody>
            </table>
            <footer>{t('Printed')} {dateTime(new Date().toISOString())} · CHRISTO CAFE</footer>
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
