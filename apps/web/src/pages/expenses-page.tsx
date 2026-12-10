import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Pencil, Plus, Settings2, Trash2, Wallet } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorMessage,
  Field,
  Input,
  KpiCard,
  Modal,
  PageTitle,
  Pagination,
  SearchInput,
  Select,
  Spinner,
  Textarea,
} from '../components/ui';
import { PeriodFilter } from '../components/period-filter';
import { api } from '../lib/api';
import { rangeFor, type PeriodSelection } from '../lib/analytics';
import { businessToday, dateOnly, dateTime, money, timeOnly } from '../lib/format';
import { PAYMENT_LABEL } from './overview-page';

type ExpenseCategory = { id: string; name: string; active: boolean; sortOrder: number; expenseCount: number; amountMinor: number };
type Expense = {
  id: string;
  amountMinor: number;
  description: string;
  categoryId: string | null;
  paymentMethod: 'CASH' | 'INSTAPAY' | null;
  occurredAt: string;
  shiftId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deleteReason: string | null;
  category: { id: string; name: string } | null;
  shift: { id: string; shiftNumber: number; shiftName: string; openedAt: string; closedAt: string | null } | null;
  user: { id: string; displayName: string; username: string };
};
type ExpenseList = { records: Expense[]; totals: { count: number; amountMinor: number }; pagination: { page: number; pageSize: number; total: number } };
type ExpenseDetail = Expense & { history: Array<{ id: string; action: string; occurredAt: string; details: unknown; actor: { displayName: string } }> };
type ShiftOption = { id: string; shiftNumber: number; shiftName: string; openedAt: string; closedAt: string | null };

const PAGE_SIZE = 25;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

/** Converts "125.50" to 12550 minor units; null when not a positive amount with ≤ 2 decimals. */
export function parseAmountMinor(value: string): number | null {
  const normalized = value.trim().replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[,،]/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const minor = Math.round(Number(normalized) * 100);
  return minor > 0 && minor <= 2_000_000_000 ? minor : null;
}

/** "2026-12-10T14:30" (Cairo wall clock) for a datetime-local input. */
export function toLocalInput(iso: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Cairo wall-clock input back to an ISO instant. */
export function fromLocalInput(value: string): string {
  const guess = new Date(`${value}:00Z`);
  for (const offsetHours of [2, 3]) {
    const candidate = new Date(guess.getTime() - offsetHours * 3_600_000);
    if (toLocalInput(candidate.toISOString()) === value) return candidate.toISOString();
  }
  return new Date(guess.getTime() - 2 * 3_600_000).toISOString();
}

export function ExpensesPage() {
  const queryClient = useQueryClient();
  const today = businessToday();
  const [period, setPeriod] = useState<PeriodSelection>({ preset: 'month', customFrom: today, customTo: today });
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [shiftId, setShiftId] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Expense | 'new' | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Expense | null>(null);
  const [managingCategories, setManagingCategories] = useState(false);

  const range = rangeFor(period);
  const params = new URLSearchParams({ from: range.from, to: range.to, page: String(page), pageSize: String(PAGE_SIZE) });
  if (search.trim()) params.set('search', search.trim());
  if (categoryId) params.set('categoryId', categoryId);
  if (shiftId) params.set('shiftId', shiftId);
  if (showDeleted) params.set('includeDeleted', 'true');

  const expenses = useQuery({
    queryKey: ['expenses', params.toString()],
    queryFn: () => api<ExpenseList>(`/admin/expenses?${params}`),
    placeholderData: (previous) => previous,
  });
  const categories = useQuery({ queryKey: ['expense-categories'], queryFn: () => api<ExpenseCategory[]>('/admin/expenses/categories') });
  const shifts = useQuery({ queryKey: ['expense-shift-options'], queryFn: () => api<ShiftOption[]>('/shifts') });
  const activeCategories = (categories.data ?? []).filter((category) => category.active);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['expenses'] });
    void queryClient.invalidateQueries({ queryKey: ['expense-categories'] });
    void queryClient.invalidateQueries({ queryKey: ['analytics'] });
    void queryClient.invalidateQueries({ queryKey: ['shift-summary'] });
  };
  const resetPage = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPage(1); };
  const data = expenses.data;

  return (
    <div>
      <PageTitle
        eyebrow="Money out"
        title="Expenses"
        description="Bills, supplies, repairs and other running costs. Stock bought from suppliers is recorded under Suppliers & purchases, so it is never counted twice."
        actions={(
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setManagingCategories(true)}><Settings2 size={16} /> Categories</Button>
            <Button onClick={() => setEditing('new')}><Plus size={16} /> Add expense</Button>
          </div>
        )}
      />

      <Card className="mb-4 space-y-3 p-4">
        <PeriodFilter value={period} onChange={resetPage(setPeriod)} />
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <SearchInput value={search} onChange={resetPage(setSearch)} placeholder="Search description, category or person" />
          <Select aria-label="Category" value={categoryId} onChange={(event) => resetPage(setCategoryId)(event.target.value)}>
            <option value="">All categories</option>
            {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}{category.active ? '' : ' (archived)'}</option>)}
          </Select>
          <Select aria-label="Shift" value={shiftId} onChange={(event) => resetPage(setShiftId)(event.target.value)}>
            <option value="">All shifts</option>
            {(shifts.data ?? []).map((shift) => <option key={shift.id} value={shift.id}>#{shift.shiftNumber} · {shift.shiftName} · {dateOnly(shift.openedAt)}</option>)}
          </Select>
          <label className="flex items-center gap-2 whitespace-nowrap text-xs font-semibold text-cafe-muted">
            <input type="checkbox" className="rounded border-cafe-sand text-cafe-leaf" checked={showDeleted} onChange={(event) => resetPage(setShowDeleted)(event.target.checked)} />
            Show deleted
          </label>
        </div>
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <KpiCard label="Total expenses" value={money(data?.totals.amountMinor ?? 0)} tone="warning" icon={<Wallet size={16} />} detail="Matching the filters (deleted excluded)" />
        <KpiCard label="Expenses recorded" value={String(data?.totals.count ?? 0)} />
        <KpiCard label="Average expense" value={money(data?.totals.count ? Math.round(data.totals.amountMinor / data.totals.count) : 0)} />
      </div>

      {expenses.error && <div className="mb-4"><ErrorMessage>{errorText(expenses.error)}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {!data && expenses.isLoading ? <Spinner label="Loading expenses…" /> : data?.records.length ? (
          <>
            <DataTable minWidth={1040}>
              <thead>
                <tr>
                  <th>ID</th><th>Description</th><th>Category</th><th className="text-end">Amount</th><th>Payment</th>
                  <th>Date</th><th>Time</th><th>Shift</th><th>Recorded by</th><th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((expense) => (
                  <tr key={expense.id} className={expense.deletedAt ? 'text-cafe-muted line-through decoration-red-400' : ''}>
                    <td className="font-mono text-[11px] text-cafe-muted">{expense.id.slice(0, 8)}</td>
                    <td className="max-w-[280px]"><bdi dir="auto" className="block truncate font-medium" title={expense.description}>{expense.description}</bdi>{expense.deletedAt && <Badge tone="danger">Deleted</Badge>}</td>
                    <td>{expense.category?.name ?? <span className="text-cafe-muted">—</span>}</td>
                    <td className="text-end font-semibold text-red-700">{money(expense.amountMinor)}</td>
                    <td>{expense.paymentMethod ? PAYMENT_LABEL[expense.paymentMethod] : '—'}</td>
                    <td className="whitespace-nowrap">{dateOnly(expense.occurredAt)}</td>
                    <td className="whitespace-nowrap">{timeOnly(expense.occurredAt)}</td>
                    <td className="whitespace-nowrap">{expense.shift ? `#${expense.shift.shiftNumber}` : '—'}</td>
                    <td>{expense.user.displayName}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" aria-label={`View expense ${expense.id.slice(0, 8)}`} onClick={() => setViewing(expense.id)}><Eye size={14} /></Button>
                        {!expense.deletedAt && <Button variant="ghost" size="sm" aria-label={`Edit expense ${expense.id.slice(0, 8)}`} onClick={() => setEditing(expense)}><Pencil size={14} /></Button>}
                        {!expense.deletedAt && <Button variant="ghost" size="sm" aria-label={`Delete expense ${expense.id.slice(0, 8)}`} className="text-red-700" onClick={() => setDeleting(expense)}><Trash2 size={14} /></Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={data.pagination.total}
              onPage={setPage}
              labels={{ previous: 'Previous', next: 'Next', summary: `Page ${page} of ${Math.max(1, Math.ceil(data.pagination.total / PAGE_SIZE))} · ${data.pagination.total} expenses` }}
            />
          </>
        ) : (
          <div className="p-5"><EmptyState title="No expenses in this selection" detail="Record a bill, purchase of supplies or repair with Add expense. It is linked to the open shift automatically." /></div>
        )}
      </Card>

      {editing && (
        <ExpenseForm
          expense={editing === 'new' ? null : editing}
          categories={activeCategories}
          shifts={shifts.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); refresh(); }}
        />
      )}
      {viewing && <ExpenseDetails id={viewing} onClose={() => setViewing(null)} />}
      {deleting && <DeleteExpense expense={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); refresh(); }} />}
      {managingCategories && <CategoryManager categories={categories.data ?? []} onClose={() => setManagingCategories(false)} onChanged={refresh} />}
    </div>
  );
}

function ExpenseForm({ expense, categories, shifts, onClose, onSaved }: {
  expense: Expense | null;
  categories: ExpenseCategory[];
  shifts: ShiftOption[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const openShift = shifts.find((shift) => !shift.closedAt);
  const [amount, setAmount] = useState(expense ? (expense.amountMinor / 100).toFixed(2) : '');
  const [description, setDescription] = useState(expense?.description ?? '');
  const [categoryId, setCategoryId] = useState(expense?.categoryId ?? '');
  const [paymentMethod, setPaymentMethod] = useState<string>(expense?.paymentMethod ?? 'CASH');
  const [occurredAt, setOccurredAt] = useState(toLocalInput(expense?.occurredAt ?? new Date().toISOString()));
  const [shiftId, setShiftId] = useState(expense ? expense.shiftId ?? '' : openShift?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const amountMinor = parseAmountMinor(amount);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        amountMinor,
        description: description.trim(),
        categoryId: categoryId || null,
        paymentMethod: paymentMethod || null,
        occurredAt: fromLocalInput(occurredAt),
        shiftId: shiftId || null,
      };
      return expense
        ? api(`/admin/expenses/${expense.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : api('/admin/expenses', { method: 'POST', body: JSON.stringify(body) });
    },
    onSuccess: onSaved,
    onError: (cause) => setError(errorText(cause)),
  });
  const valid = amountMinor !== null && description.trim().length > 0 && Boolean(occurredAt);
  return (
    <Modal
      title={expense ? 'Edit expense' : 'Add expense'}
      description={expense ? `Recorded by ${expense.user.displayName} on ${dateTime(expense.createdAt)}. Changes are kept in the audit history.` : 'Money that left the café for running costs.'}
      onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => { setError(null); save.mutate(); }}>{save.isPending ? 'Saving…' : 'Save expense'}</Button>
        </>
      )}
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); if (valid) save.mutate(); }}>
        <Field label="Amount (EGP)" error={amount && amountMinor === null ? 'Enter an amount greater than zero, e.g. 125.50' : undefined}>
          <Input inputMode="decimal" autoFocus value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Category">
          <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
            <option value="">No category</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Description (Arabic or English)">
            <Textarea dir="auto" rows={2} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="e.g. فاتورة كهرباء / Electricity bill" />
          </Field>
        </div>
        <Field label="Payment method">
          <Select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
            <option value="CASH">Cash</option>
            <option value="INSTAPAY">InstaPay</option>
            <option value="">Not recorded</option>
          </Select>
        </Field>
        <Field label="Date and time (Cairo)">
          <Input type="datetime-local" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Related shift">
            <Select value={shiftId} onChange={(event) => setShiftId(event.target.value)}>
              <option value="">Not linked to a shift</option>
              {shifts.map((shift) => <option key={shift.id} value={shift.id}>#{shift.shiftNumber} · {shift.shiftName} · {dateTime(shift.openedAt)}{shift.closedAt ? '' : ' (open)'}</option>)}
            </Select>
          </Field>
        </div>
        {error && <div className="sm:col-span-2"><ErrorMessage>{error}</ErrorMessage></div>}
      </form>
    </Modal>
  );
}

function ExpenseDetails({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery({ queryKey: ['expense', id], queryFn: () => api<ExpenseDetail>(`/admin/expenses/${id}`) });
  const expense = detail.data;
  return (
    <Modal title="Expense details" description={expense ? `ID ${expense.id}` : undefined} onClose={onClose} size="lg" footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {detail.isLoading && <Spinner label="Loading…" />}
      {detail.error && <ErrorMessage>{errorText(detail.error)}</ErrorMessage>}
      {expense && (
        <div className="space-y-5 text-sm">
          {expense.deletedAt && <ErrorMessage>Deleted on {dateTime(expense.deletedAt)} — {expense.deleteReason}</ErrorMessage>}
          <dl className="grid gap-3 sm:grid-cols-3">
            <Detail label="Amount" value={money(expense.amountMinor)} />
            <Detail label="Category" value={expense.category?.name ?? '—'} />
            <Detail label="Payment" value={expense.paymentMethod ? PAYMENT_LABEL[expense.paymentMethod]! : '—'} />
            <Detail label="Date & time" value={dateTime(expense.occurredAt)} />
            <Detail label="Shift" value={expense.shift ? `#${expense.shift.shiftNumber} · ${expense.shift.shiftName}` : '—'} />
            <Detail label="Recorded by" value={expense.user.displayName} />
          </dl>
          <div>
            <p className="text-xs font-semibold text-cafe-muted">Description</p>
            <bdi dir="auto" className="mt-1 block whitespace-pre-wrap rounded-xl bg-cafe-cream p-3">{expense.description}</bdi>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-cafe-muted">Audit history</p>
            <ol className="space-y-2">
              {expense.history.map((event) => (
                <li key={event.id} className="rounded-xl border border-cafe-sand p-3 text-xs">
                  <div className="flex justify-between gap-2"><span className="font-semibold">{event.action.replace('EXPENSE_', '').toLowerCase()}</span><span className="text-cafe-muted">{dateTime(event.occurredAt)} · {event.actor.displayName}</span></div>
                  <HistoryChange details={event.details} />
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </Modal>
  );
}

function HistoryChange({ details }: { details: unknown }) {
  const value = details as { previous?: Record<string, unknown>; current?: Record<string, unknown>; reason?: string } | null;
  const changes = useMemo(() => {
    if (!value?.previous || !value.current) return [];
    return Object.keys(value.current).filter((key) => JSON.stringify(value.previous?.[key]) !== JSON.stringify(value.current?.[key]));
  }, [value]);
  const show = (key: string, raw: unknown) => key === 'amountMinor' && typeof raw === 'number' ? money(raw) : key === 'occurredAt' && typeof raw === 'string' ? dateTime(raw) : String(raw ?? '—');
  return (
    <div className="mt-1 text-cafe-muted">
      {changes.map((key) => <div key={key}>{key.replace('Minor', '')}: {show(key, value?.previous?.[key])} → {show(key, value?.current?.[key])}</div>)}
      {value?.reason && <div>Reason: {value.reason}</div>}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl bg-cafe-cream/70 p-3"><dt className="text-[11px] text-cafe-muted">{label}</dt><dd className="mt-0.5 font-semibold">{value}</dd></div>;
}

function DeleteExpense({ expense, onClose, onDeleted }: { expense: Expense; onClose: () => void; onDeleted: () => void }) {
  const [reason, setReason] = useState('');
  const remove = useMutation({
    mutationFn: () => api(`/admin/expenses/${expense.id}`, { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) }),
    onSuccess: onDeleted,
  });
  return (
    <ConfirmDialog
      title="Delete this expense?"
      message={<p>The expense <strong dir="auto">{expense.description}</strong> ({money(expense.amountMinor)}) will be removed from totals. It stays in the records as deleted, with your reason, and can be reviewed with “Show deleted”.</p>}
      confirmLabel={remove.isPending ? 'Deleting…' : 'Delete expense'}
      cancelLabel="Cancel"
      danger
      busy={remove.isPending}
      confirmDisabled={!reason.trim()}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      <Field label="Reason for deleting (required)">
        <Input dir="auto" autoFocus value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Entered twice" />
      </Field>
      {remove.error && <ErrorMessage>{errorText(remove.error)}</ErrorMessage>}
    </ConfirmDialog>
  );
}

function CategoryManager({ categories, onClose, onChanged }: { categories: ExpenseCategory[]; onClose: () => void; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: (input: { id?: string; body: Record<string, unknown> }) => input.id
      ? api(`/admin/expenses/categories/${input.id}`, { method: 'PATCH', body: JSON.stringify(input.body) })
      : api('/admin/expenses/categories', { method: 'POST', body: JSON.stringify(input.body) }),
    onSuccess: () => { setName(''); setRenaming(null); setError(null); onChanged(); },
    onError: (cause) => setError(errorText(cause)),
  });
  return (
    <Modal title="Expense categories" description="Archived categories stay on past expenses but can no longer be chosen." onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Done</Button>}>
      <form className="mb-4 flex gap-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) mutation.mutate({ body: { name: name.trim() } }); }}>
        <Input dir="auto" value={name} onChange={(event) => setName(event.target.value)} placeholder="New category name" aria-label="New category name" />
        <Button type="submit" disabled={!name.trim() || mutation.isPending}><Plus size={16} /> Add</Button>
      </form>
      {error && <div className="mb-3"><ErrorMessage>{error}</ErrorMessage></div>}
      <ul className="divide-y divide-cafe-sand rounded-xl border border-cafe-sand">
        {categories.map((category) => (
          <li key={category.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
            {renaming?.id === category.id ? (
              <form className="flex flex-1 gap-2" onSubmit={(event) => { event.preventDefault(); mutation.mutate({ id: category.id, body: { name: renaming.name.trim() } }); }}>
                <Input dir="auto" autoFocus value={renaming.name} onChange={(event) => setRenaming({ id: category.id, name: event.target.value })} aria-label="Category name" />
                <Button size="sm" type="submit" disabled={!renaming.name.trim()}>Save</Button>
                <Button size="sm" variant="ghost" type="button" onClick={() => setRenaming(null)}>Cancel</Button>
              </form>
            ) : (
              <>
                <span className={`flex-1 font-medium ${category.active ? '' : 'text-cafe-muted'}`}>{category.name}</span>
                <span className="text-xs text-cafe-muted">{category.expenseCount} · {money(category.amountMinor)}</span>
                {!category.active && <Badge>Archived</Badge>}
                <Button size="sm" variant="ghost" onClick={() => setRenaming({ id: category.id, name: category.name })}>Rename</Button>
                <Button size="sm" variant="ghost" onClick={() => mutation.mutate({ id: category.id, body: { active: !category.active } })}>{category.active ? 'Archive' : 'Restore'}</Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
