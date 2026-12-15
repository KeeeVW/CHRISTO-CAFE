import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Armchair, Banknote, Smartphone, UserRound } from 'lucide-react';
import { api } from '../lib/api';
import { businessQueryKeys } from '../lib/business-query-cache';
import { money, normalizeDigits, numberText, timeOnly } from '../lib/format';
import { t, tError } from '../lib/i18n';
import type { CashReconciliation, HeldOrder } from '../lib/records';
import { Button, ErrorMessage, Field, Input, Modal, Select } from './ui';

// ------------------------------------------------------------------ drawer reconciliation

/** Expected cash in the drawer and expected InstaPay for one shift. */
export function DrawerReconciliation({ cash, compact = false }: { cash: CashReconciliation; compact?: boolean }) {
  const row = (label: string, value: number, options: { sign?: '+' | '−'; strong?: boolean; muted?: boolean } = {}) => (
    <div className={`flex items-center justify-between gap-3 ${options.strong ? 'border-t border-cafe-sand pt-2 text-base font-bold' : 'text-sm'} ${options.muted ? 'text-cafe-muted' : ''}`}>
      <span>{options.sign ? `${options.sign} ` : ''}{label}</span>
      <span className="whitespace-nowrap tabular-nums">{money(value)}</span>
    </div>
  );
  return (
    <div className={`grid gap-3 ${compact ? '' : 'sm:grid-cols-2'}`}>
      <section className="rounded-xl border border-cafe-sand bg-white p-4" aria-label={t('Cash drawer')}>
        <h3 className="mb-3 flex items-center gap-2 text-sm font-bold"><Banknote size={16} className="text-cafe-leaf" />{t('Cash drawer')}</h3>
        <div className="space-y-1.5">
          {row(t('Opening cash'), cash.openingCashMinor)}
          {row(t('Cash sales'), cash.cashSalesMinor, { sign: '+' })}
          {row(t('Expected before expenses'), cash.expectedCashBeforeExpensesMinor, { strong: true })}
          {row(t('Cash expenses from the drawer'), cash.cashExpensesMinor, { sign: '−' })}
          <div className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
            {row(t('Should be in the drawer now'), cash.expectedCashAfterExpensesMinor, { strong: true })}
          </div>
        </div>
      </section>
      <section className="rounded-xl border border-cafe-sand bg-white p-4" aria-label={t('InstaPay')}>
        <h3 className="mb-3 flex items-center gap-2 text-sm font-bold"><Smartphone size={16} className="text-cafe-leaf" />{t('InstaPay')}</h3>
        <div className="space-y-1.5">
          {row(t('InstaPay sales'), cash.instapaySalesMinor)}
          {row(t('Expenses paid by InstaPay'), cash.instapayExpensesMinor, { sign: '−' })}
          <div className="rounded-lg bg-sky-50 px-3 py-2 text-sky-900">
            {row(t('Expected InstaPay'), cash.expectedInstapayMinor, { strong: true })}
          </div>
          {cash.unspecifiedSalesMinor > 0 && row(t('Sales without a payment method'), cash.unspecifiedSalesMinor, { muted: true })}
          {cash.otherExpensesMinor > 0 && row(t('Expenses without a payment method (not deducted)'), cash.otherExpensesMinor, { muted: true })}
        </div>
      </section>
    </div>
  );
}

type ShiftSummaryForClose = {
  cash: CashReconciliation;
  openBills: number;
  finance: { salesCount: number; revenueMinor: number };
  expenses: Array<{ id: string; description: string; amountMinor: number; paymentMethod: 'CASH' | 'INSTAPAY' | null; category: string | null }>;
};

export function CloseShiftDialog({ busy, onConfirm, onCancel }: { busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const summary = useQuery({
    queryKey: [...businessQueryKeys.shiftSummary, 'current-close'],
    queryFn: () => api<ShiftSummaryForClose>('/shifts/current/summary'),
    staleTime: 0,
  });
  return (
    <Modal
      title={t('Close this shift?')}
      description={t('Count the drawer and compare it with the amounts below before closing.')}
      onClose={onCancel}
      size="lg"
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>{t('Cancel')}</Button>
          <Button onClick={onConfirm} disabled={busy || summary.isLoading}>{busy ? t('Closing…') : t('Close shift')}</Button>
        </>
      )}
    >
      {summary.isLoading && <p className="py-6 text-center text-sm text-cafe-muted">{t('Calculating the drawer…')}</p>}
      {summary.error && <ErrorMessage>{tError(summary.error instanceof Error ? summary.error.message : 'Could not load the shift totals')}</ErrorMessage>}
      {summary.data && (
        <div className="space-y-4">
          {summary.data.openBills > 0 && (
            <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
              {t('{count} open bills have not been paid yet. They stay open for the next shift.', { count: numberText(summary.data.openBills) })}
            </div>
          )}
          <div className="flex flex-wrap gap-4 text-sm">
            <span>{t('Sales')}: <b>{money(summary.data.finance.revenueMinor)}</b></span>
            <span>{t('Receipts')}: <b>{numberText(summary.data.finance.salesCount)}</b></span>
          </div>
          <DrawerReconciliation cash={summary.data.cash} />
          {summary.data.expenses.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-bold">{t('Expenses during this shift')}</h3>
              <ul className="space-y-1 text-sm">
                {summary.data.expenses.map((expense) => (
                  <li key={expense.id} className="flex justify-between gap-3 rounded-lg bg-cafe-cream px-3 py-1.5">
                    <bdi>{expense.description}{expense.category ? ` · ${expense.category}` : ''}</bdi>
                    <span className="whitespace-nowrap">{money(expense.amountMinor)} · {expense.paymentMethod === 'INSTAPAY' ? t('InstaPay') : expense.paymentMethod === 'CASH' ? t('Cash') : t('Not specified')}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ drawer expense (cashier)

export function parseMoneyInput(value: string): number | null {
  const normalized = normalizeDigits(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(amount) ? amount : null;
}

export function CashierExpenseDialog({ onSaved, onClose }: { onSaved: () => void; onClose: () => void }) {
  const categories = useQuery({
    queryKey: [...businessQueryKeys.expenses, 'cashier-categories'],
    queryFn: () => api<Array<{ id: string; name: string }>>('/expense-categories'),
  });
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'INSTAPAY'>('CASH');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(): Promise<void> {
    const amountMinor = parseMoneyInput(amount);
    if (!amountMinor || amountMinor <= 0) {
      setError(t('Enter the amount as a number greater than 0.'));
      return;
    }
    if (!description.trim()) {
      setError(t('Write what the money was spent on.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/expenses', {
        method: 'POST',
        body: JSON.stringify({ amountMinor, description: description.trim(), categoryId: categoryId || null, paymentMethod }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the expense');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t('Expense from the drawer')}
      description={t('Money taken out during your shift (for example ice, cleaning supplies or a delivery). It is deducted from the expected drawer amount.')}
      onClose={onClose}
      size="sm"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
          <Button onClick={() => void save()} disabled={busy}>{busy ? t('Saving…') : t('Save expense')}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <Field label={t('Amount (EGP)')}>
          <Input inputMode="decimal" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} aria-label={t('Amount (EGP)')} />
        </Field>
        <Field label={t('Spent on')}>
          <Input dir="auto" maxLength={240} value={description} onChange={(event) => setDescription(event.target.value)} aria-label={t('Spent on')} />
        </Field>
        <Field label={t('Expense type')}>
          <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} aria-label={t('Expense type')}>
            <option value="">{t('Other / not listed')}</option>
            {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </Select>
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-semibold">{t('Paid by')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {(['CASH', 'INSTAPAY'] as const).map((method) => (
              <button
                key={method}
                type="button"
                aria-pressed={paymentMethod === method}
                onClick={() => setPaymentMethod(method)}
                className={`rounded-xl border px-3 py-2 text-sm font-semibold ${paymentMethod === method ? 'border-cafe-leaf bg-cafe-leaf text-white' : 'border-cafe-sand bg-white text-cafe-muted'}`}
              >
                {method === 'CASH' ? t('Cash from the drawer') : t('InstaPay')}
              </button>
            ))}
          </div>
        </fieldset>
        {error && <ErrorMessage>{tError(error)}</ErrorMessage>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ open bills (tables)

export function billTitle(bill: Pick<HeldOrder, 'label' | 'tableNumber' | 'orderNumber'>): string {
  const parts = [
    bill.tableNumber ? t('Table {number}', { number: bill.tableNumber }) : null,
    bill.label?.trim() || null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : t('Bill #{number}', { number: bill.orderNumber });
}

/** Name and/or table for a bill kept aside. */
export function SaveBillDialog({
  tableCount,
  busyTables,
  initial,
  busy,
  error,
  onSave,
  onClose,
}: {
  tableCount: number;
  busyTables: Set<number>;
  initial: { label: string; tableNumber: number | null };
  busy: boolean;
  error: string | null;
  onSave: (value: { label: string; tableNumber: number | null }) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(initial.label);
  const [tableNumber, setTableNumber] = useState<number | null>(initial.tableNumber);
  const [localError, setLocalError] = useState<string | null>(null);
  const save = () => {
    if (!label.trim() && !tableNumber) {
      setLocalError(t('Give the bill a name or a table number'));
      return;
    }
    onSave({ label: label.trim(), tableNumber });
  };
  return (
    <Modal
      title={t('Keep this bill open')}
      description={t('The order is saved without payment. Open it later from “Open bills” to add items or take payment.')}
      onClose={onClose}
      size="md"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
          <Button onClick={save} disabled={busy}>{busy ? t('Saving…') : t('Save bill')}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <Field label={t('Customer name')}>
          <Input dir="auto" autoFocus maxLength={120} value={label} onChange={(event) => { setLabel(event.target.value); setLocalError(null); }} placeholder={t('For example: Ahmed')} aria-label={t('Customer name')} />
        </Field>
        {tableCount > 0 && (
          <div>
            <div className="mb-2 text-xs font-semibold">{t('Table')}</div>
            <TableGrid tableCount={tableCount} busyTables={busyTables} selected={tableNumber} onSelect={(value) => { setTableNumber(value); setLocalError(null); }} allowNone />
          </div>
        )}
        {(localError || error) && <ErrorMessage>{tError(localError ?? error ?? '')}</ErrorMessage>}
      </div>
    </Modal>
  );
}

export function TableGrid({
  tableCount,
  busyTables,
  selected,
  onSelect,
  allowNone = false,
}: {
  tableCount: number;
  busyTables: Set<number>;
  selected: number | null;
  onSelect: (table: number | null) => void;
  allowNone?: boolean;
}) {
  return (
    <div className="grid grid-cols-5 gap-2 sm:grid-cols-8" role="radiogroup" aria-label={t('Table')}>
      {allowNone && (
        <button
          type="button"
          role="radio"
          aria-checked={selected === null}
          onClick={() => onSelect(null)}
          className={`col-span-2 rounded-xl border px-2 py-2 text-xs font-semibold ${selected === null ? 'border-cafe-leaf bg-cafe-leaf text-white' : 'border-cafe-sand bg-white text-cafe-muted'}`}
        >
          {t('No table')}
        </button>
      )}
      {Array.from({ length: tableCount }, (_, index) => index + 1).map((table) => {
        const busy = busyTables.has(table) && selected !== table;
        return (
          <button
            key={table}
            type="button"
            role="radio"
            aria-checked={selected === table}
            title={busy ? t('Table {number} already has an open bill', { number: table }) : undefined}
            onClick={() => onSelect(table)}
            className={`relative rounded-xl border px-2 py-2 text-sm font-bold ${
              selected === table
                ? 'border-cafe-leaf bg-cafe-leaf text-white'
                : busy ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-cafe-sand bg-white text-cafe-ink hover:bg-cafe-cream'
            }`}
          >
            {numberText(table)}
            {busy && <span className="absolute end-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" />}
          </button>
        );
      })}
    </div>
  );
}

export function OpenBillsDialog({
  bills,
  tableCount,
  activeBillId,
  onOpen,
  onClose,
}: {
  bills: HeldOrder[];
  tableCount: number;
  activeBillId: string | null;
  onOpen: (bill: HeldOrder) => void;
  onClose: () => void;
}) {
  const byTable = useMemo(() => {
    const map = new Map<number, HeldOrder[]>();
    for (const bill of bills) {
      if (!bill.tableNumber) continue;
      map.set(bill.tableNumber, [...(map.get(bill.tableNumber) ?? []), bill]);
    }
    return map;
  }, [bills]);
  const billCard = (bill: HeldOrder) => (
    <button
      key={bill.id}
      type="button"
      onClick={() => onOpen(bill)}
      className={`flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-start hover:bg-cafe-cream ${bill.id === activeBillId ? 'border-cafe-leaf ring-2 ring-cafe-leaf/30' : 'border-cafe-sand'}`}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2 font-semibold">
          {bill.tableNumber ? <Armchair size={15} className="text-cafe-leaf" /> : <UserRound size={15} className="text-cafe-leaf" />}
          <bdi>{billTitle(bill)}</bdi>
        </div>
        <div className="mt-1 line-clamp-2 text-xs text-cafe-muted">
          {bill.lines.map((line) => `${numberText(Number(line.quantity))}× ${line.productName}${line.optionName ? ` (${line.optionName})` : ''}`).join('، ')}
        </div>
        <div className="mt-1 text-[11px] text-cafe-muted">{t('Opened at {time} by {name}', { time: timeOnly(bill.createdAt), name: bill.creator.displayName })}</div>
      </div>
      <div className="whitespace-nowrap font-display text-base font-bold">{money(bill.totalMinor)}</div>
    </button>
  );
  const withoutTable = bills.filter((bill) => !bill.tableNumber);
  return (
    <Modal title={t('Open bills')} description={t('Bills kept aside that have not been paid yet. Choose one to add items or take payment.')} onClose={onClose} size="lg">
      {!bills.length && <p className="py-8 text-center text-sm text-cafe-muted">{t('There are no open bills.')}</p>}
      {tableCount > 0 && (
        <div className="mb-5">
          <h3 className="mb-2 text-sm font-bold">{t('Tables')}</h3>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
            {Array.from({ length: tableCount }, (_, index) => index + 1).map((table) => {
              const tableBills = byTable.get(table) ?? [];
              const total = tableBills.reduce((sum, bill) => sum + bill.totalMinor, 0);
              return (
                <button
                  key={table}
                  type="button"
                  disabled={!tableBills.length}
                  onClick={() => tableBills[0] && onOpen(tableBills[0])}
                  className={`rounded-xl border p-2 text-center ${tableBills.length ? 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100' : 'border-cafe-sand bg-white text-cafe-muted'}`}
                >
                  <div className="text-base font-bold">{numberText(table)}</div>
                  <div className="text-[10px] font-semibold">{tableBills.length ? money(total) : t('Free')}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {bills.some((bill) => bill.tableNumber) && (
        <div className="mb-4 space-y-2">
          <h3 className="text-sm font-bold">{t('Bills on tables')}</h3>
          {bills.filter((bill) => bill.tableNumber).map(billCard)}
        </div>
      )}
      {withoutTable.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold">{t('Bills by name')}</h3>
          {withoutTable.map(billCard)}
        </div>
      )}
    </Modal>
  );
}
