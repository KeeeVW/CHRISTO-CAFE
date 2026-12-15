import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Pencil, Plus, ShoppingCart, Truck, X } from 'lucide-react';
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
  SearchInput,
  SectionTitle,
  Select,
  Spinner,
  Textarea,
} from '../components/ui';
import { api } from '../lib/api';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { businessDayBounds, dateOnly, dateTime, money } from '../lib/format';
import { fromLocalInput, parseAmountMinor, toLocalInput } from './expenses-page';
import type { StockItem } from './inventory-page';

type Supplier = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  suppliedItems: string | null;
  active: boolean;
  createdAt: string;
  _count: { purchases: number };
  purchasedMaterials: string[];
  totalPurchasedMinor: number;
  lastPurchaseAt: string | null;
};
type Purchase = {
  id: string;
  reference: string | null;
  notes: string | null;
  receivedAt: string;
  supplier: { id: string; name: string };
  user: { displayName: string };
  lines: Array<{ id: string; inventoryItemId: string; quantity: string; unitNameSnapshot: string; unitCostMinor: string; inventoryItem: { name: string; unit: string } }>;
  totalMinor: number;
};
type SupplierDetail = Supplier & { purchases: Purchase[] };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'The request failed.';
}

function quantityText(value: string | number): string {
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

export function SuppliersPage() {
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const [purchaseFor, setPurchaseFor] = useState<string | 'any' | null>(null);
  const term = search.trim();
  const suppliers = useQuery({
    queryKey: [...businessQueryKeys.suppliers, term],
    queryFn: () => api<Supplier[]>(`/admin/suppliers${term ? `?search=${encodeURIComponent(term)}` : ''}`),
    placeholderData: (previous) => previous,
  });
  const all = useQuery({ queryKey: [...businessQueryKeys.suppliers, ''], queryFn: () => api<Supplier[]>('/admin/suppliers') });
  const list = suppliers.data ?? [];
  const everyone = all.data ?? [];
  const refresh = () => void refreshBusinessData(client, 'supplier');

  return (
    <div>
      <PageTitle
        eyebrow="Purchasing"
        title="Suppliers & purchases"
        description="Who you buy from, what you bought and what it cost. Receiving a purchase adds the stock to Inventory; purchases are never counted as expenses."
        actions={(
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setEditing('new')}><Plus size={16} /> Add supplier</Button>
            <Button onClick={() => setPurchaseFor('any')} disabled={!everyone.some((supplier) => supplier.active)}><ShoppingCart size={16} /> Record purchase</Button>
          </div>
        )}
      />
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <KpiCard label="Active suppliers" value={String(everyone.filter((supplier) => supplier.active).length)} icon={<Truck size={16} />} />
        <KpiCard label="Total purchased (all time)" value={money(everyone.reduce((sum, supplier) => sum + supplier.totalPurchasedMinor, 0))} />
        <KpiCard label="Purchase invoices" value={String(everyone.reduce((sum, supplier) => sum + supplier._count.purchases, 0))} />
      </div>

      <Card className="mb-4 p-4">
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone, contact, materials supplied (e.g. Ice Cream) or invoice reference" />
      </Card>
      {suppliers.error && <div className="mb-4"><ErrorMessage>{errorText(suppliers.error)}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {!suppliers.data && suppliers.isLoading ? <Spinner label="Loading suppliers…" /> : list.length ? (
          <DataTable minWidth={1040}>
            <thead>
              <tr><th>Supplier</th><th>Phone</th><th>Supplies</th><th className="text-end">Purchases</th><th className="text-end">Total purchased</th><th>Last purchase</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {list.map((supplier) => {
                const supplies = [supplier.suppliedItems, ...supplier.purchasedMaterials].filter(Boolean).join(' · ');
                return (
                  <tr key={supplier.id} className="is-clickable" onClick={() => setViewing(supplier.id)}>
                    <td><bdi className="font-medium">{supplier.name}</bdi>{supplier.email && <span className="block text-[11px] text-cafe-muted">{supplier.email}</span>}</td>
                    <td className="whitespace-nowrap" dir="ltr">{supplier.phone ?? '—'}</td>
                    <td className="max-w-[300px]"><bdi className="block truncate text-xs" title={supplies}>{supplies || '—'}</bdi></td>
                    <td className="text-end">{supplier._count.purchases}</td>
                    <td className="whitespace-nowrap text-end font-semibold">{money(supplier.totalPurchasedMinor)}</td>
                    <td className="whitespace-nowrap">{supplier.lastPurchaseAt ? dateOnly(supplier.lastPurchaseAt) : '—'}</td>
                    <td><Badge tone={supplier.active ? 'success' : 'neutral'}>{supplier.active ? 'Active' : 'Inactive'}</Badge></td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" aria-label={`View ${supplier.name}`} onClick={(event) => { event.stopPropagation(); setViewing(supplier.id); }}><Eye size={14} /></Button>
                        {supplier.active && <Button size="sm" variant="ghost" aria-label={`Record purchase from ${supplier.name}`} onClick={(event) => { event.stopPropagation(); setPurchaseFor(supplier.id); }}><ShoppingCart size={14} /></Button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        ) : <div className="p-5"><EmptyState title={term ? 'No suppliers match this search' : 'No suppliers yet'} detail={term ? 'Search looks at names, phone numbers, contact details, supplied materials and invoice references.' : 'Add a supplier before recording purchases.'} /></div>}
      </Card>

      <PurchaseList suppliers={everyone} />

      {viewing && (
        <SupplierDetails
          id={viewing}
          onClose={() => setViewing(null)}
          onEdit={(supplier) => { setViewing(null); setEditing(supplier); }}
          onPurchase={(id) => { setViewing(null); setPurchaseFor(id); }}
          onChanged={refresh}
        />
      )}
      {editing && <SupplierForm supplier={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
      {purchaseFor && (
        <PurchaseForm
          suppliers={everyone.filter((supplier) => supplier.active)}
          supplierId={purchaseFor === 'any' ? '' : purchaseFor}
          onClose={() => setPurchaseFor(null)}
          onSaved={() => { setPurchaseFor(null); void refreshBusinessData(client, ['purchase', 'supplier']); }}
        />
      )}
    </div>
  );
}

function SupplierDetails({ id, onClose, onEdit, onPurchase, onChanged }: {
  id: string;
  onClose: () => void;
  onEdit: (supplier: Supplier) => void;
  onPurchase: (id: string) => void;
  onChanged: () => void;
}) {
  const detail = useQuery({ queryKey: [...businessQueryKeys.suppliers, 'detail', id], queryFn: () => api<SupplierDetail>(`/admin/suppliers/${id}`) });
  const [confirmToggle, setConfirmToggle] = useState(false);
  const toggle = useMutation({
    mutationFn: (active: boolean) => api(`/admin/suppliers/${id}`, { method: 'PATCH', body: JSON.stringify({ active }) }),
    onSuccess: () => { setConfirmToggle(false); onChanged(); void detail.refetch(); },
  });
  const supplier = detail.data;
  return (
    <Modal title={supplier?.name ?? 'Supplier'} description={supplier ? `Supplier since ${dateOnly(supplier.createdAt)}` : undefined} onClose={onClose} size="xl"
      footer={supplier && (
        <>
          <Button variant="ghost" className="me-auto" onClick={() => setConfirmToggle(true)}>{supplier.active ? 'Deactivate supplier' : 'Reactivate supplier'}</Button>
          <Button variant="secondary" onClick={() => onEdit(supplier)}>Edit details</Button>
          {supplier.active && <Button onClick={() => onPurchase(supplier.id)}><ShoppingCart size={16} /> Record purchase</Button>}
        </>
      )}>
      {detail.isLoading && <Spinner label="Loading supplier…" />}
      {detail.error && <ErrorMessage>{errorText(detail.error)}</ErrorMessage>}
      {supplier && (
        <div className="space-y-5 text-sm">
          <dl className="grid gap-2 sm:grid-cols-4">
            <Tile label="Phone" value={supplier.phone ?? '—'} ltr />
            <Tile label="Email / contact" value={supplier.email ?? '—'} ltr />
            <Tile label="Total purchased" value={money(supplier.totalPurchasedMinor)} />
            <Tile label="Last purchase" value={supplier.lastPurchaseAt ? dateTime(supplier.lastPurchaseAt) : '—'} />
          </dl>
          {(supplier.suppliedItems || supplier.notes) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {supplier.suppliedItems && <div><p className="text-xs font-semibold text-cafe-muted">Supplies</p><bdi className="mt-1 block">{supplier.suppliedItems}</bdi></div>}
              {supplier.notes && <div><p className="text-xs font-semibold text-cafe-muted">Notes</p><bdi className="mt-1 block whitespace-pre-wrap">{supplier.notes}</bdi></div>}
            </div>
          )}
          {supplier.purchasedMaterials.length > 0 && (
            <div>
              <p className="mb-1.5 text-xs font-semibold text-cafe-muted">Materials bought from this supplier</p>
              <div className="flex flex-wrap gap-1.5">{supplier.purchasedMaterials.map((name) => <Badge key={name}>{name}</Badge>)}</div>
            </div>
          )}
          <div>
            <p className="mb-2 text-xs font-semibold text-cafe-muted">Purchase history ({supplier.purchases.length})</p>
            {supplier.purchases.length ? <PurchaseTable purchases={supplier.purchases} hideSupplier /> : <p className="text-xs text-cafe-muted">No purchases recorded yet.</p>}
          </div>
        </div>
      )}
      {confirmToggle && supplier && (
        <ConfirmDialog
          title={supplier.active ? `Deactivate ${supplier.name}?` : `Reactivate ${supplier.name}?`}
          message={supplier.active ? 'Inactive suppliers cannot be chosen for new purchases. Their purchase history is kept.' : 'The supplier can be chosen for new purchases again.'}
          confirmLabel={supplier.active ? 'Deactivate' : 'Reactivate'}
          cancelLabel="Cancel"
          danger={supplier.active}
          busy={toggle.isPending}
          onConfirm={() => toggle.mutate(!supplier.active)}
          onCancel={() => setConfirmToggle(false)}
        >
          {toggle.error && <ErrorMessage>{errorText(toggle.error)}</ErrorMessage>}
        </ConfirmDialog>
      )}
    </Modal>
  );
}

function Tile({ label, value, ltr = false }: { label: string; value: string; ltr?: boolean }) {
  return <div className="rounded-xl bg-cafe-cream/70 p-3"><dt className="text-[11px] text-cafe-muted">{label}</dt><dd className="mt-0.5 break-words font-semibold" dir={ltr ? 'ltr' : undefined}>{value}</dd></div>;
}

function SupplierForm({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: supplier?.name ?? '',
    phone: supplier?.phone ?? '',
    email: supplier?.email ?? '',
    suppliedItems: supplier?.suppliedItems ?? '',
    notes: supplier?.notes ?? '',
  });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name.trim(),
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        suppliedItems: form.suppliedItems.trim() || null,
        notes: form.notes.trim() || null,
      };
      return supplier
        ? api(`/admin/suppliers/${supplier.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : api('/admin/suppliers', { method: 'POST', body: JSON.stringify(body) });
    },
    onSuccess: onSaved,
  });
  return (
    <Modal title={supplier ? `Edit ${supplier.name}` : 'Add supplier'} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!form.name.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save supplier'}</Button></>}>
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); if (form.name.trim()) save.mutate(); }}>
        <div className="sm:col-span-2"><Field label="Supplier name"><Input dir="auto" autoFocus value={form.name} onChange={set('name')} maxLength={160} /></Field></div>
        <Field label="Phone"><Input dir="ltr" inputMode="tel" value={form.phone} onChange={set('phone')} maxLength={40} /></Field>
        <Field label="Email (optional)"><Input dir="ltr" type="email" value={form.email} onChange={set('email')} maxLength={254} /></Field>
        <div className="sm:col-span-2"><Field label="What they supply"><Input dir="auto" value={form.suppliedItems} onChange={set('suppliedItems')} maxLength={500} placeholder="e.g. Ice cream, milk, cups" /></Field></div>
        <div className="sm:col-span-2"><Field label="Notes"><Textarea dir="auto" rows={2} value={form.notes} onChange={set('notes')} maxLength={500} placeholder="Contact person, delivery days, payment terms…" /></Field></div>
        {save.error && <div className="sm:col-span-2"><ErrorMessage>{errorText(save.error)}</ErrorMessage></div>}
      </form>
    </Modal>
  );
}

type Line = { itemId: string; unitId: string; quantity: string; unitPrice: string; unitName?: string };
const emptyLine = (): Line => ({ itemId: '', unitId: '', quantity: '', unitPrice: '' });

function PurchaseForm({ suppliers, supplierId, purchase, onClose, onSaved }: {
  suppliers: Supplier[];
  supplierId: string;
  /** When given, the form corrects this purchase instead of recording a new one. */
  purchase?: Purchase;
  onClose: () => void;
  onSaved: () => void;
}) {
  const inventory = useQuery({ queryKey: businessQueryKeys.inventory, queryFn: () => api<StockItem[]>('/admin/inventory') });
  const items = inventory.data ?? [];
  const [supplier, setSupplier] = useState(purchase?.supplier.id ?? supplierId);
  const [reference, setReference] = useState(purchase?.reference ?? '');
  const [receivedAt, setReceivedAt] = useState(toLocalInput(purchase?.receivedAt ?? new Date().toISOString()));
  const [notes, setNotes] = useState(purchase?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(() => purchase
    ? purchase.lines.map((line) => ({
        itemId: line.inventoryItemId,
        unitId: '',
        unitName: line.unitNameSnapshot,
        quantity: quantityText(line.quantity).replace(/,/g, ''),
        unitPrice: (Number(line.unitCostMinor) / 100).toFixed(2),
      }))
    : [emptyLine()]);
  // Lines of a saved purchase name their unit; pick the matching unit once the stock items load.
  useEffect(() => {
    if (!items.length) return;
    setLines((current) => current.map((line) => {
      if (!line.unitName) return line;
      const item = items.find((candidate) => candidate.id === line.itemId);
      const unit = item && line.unitName !== item.unit ? item.units.find((candidate) => candidate.name === line.unitName) : undefined;
      return { ...line, unitId: unit?.id ?? '', unitName: undefined };
    }));
  }, [items]);
  const missingItems = purchase ? lines.filter((line) => line.itemId && !items.some((item) => item.id === line.itemId)).length : 0;
  const update = (index: number, patch: Partial<Line>) => setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  const parsed = lines.map((line) => {
    const quantityOk = /^\d+(\.\d{1,3})?$/.test(line.quantity.trim()) && Number(line.quantity) > 0;
    const costMinor = line.unitPrice.trim() === '0' ? 0 : parseAmountMinor(line.unitPrice);
    return { line, quantityOk, costMinor, totalMinor: quantityOk && costMinor !== null ? Math.round(Number(line.quantity) * costMinor) : null };
  });
  const complete = parsed.every((row) => row.line.itemId && row.quantityOk && row.costMinor !== null);
  const total = parsed.reduce((sum, row) => sum + (row.totalMinor ?? 0), 0);
  const save = useMutation({
    mutationFn: () => api(purchase ? `/admin/purchases/${purchase.id}` : '/admin/purchases', {
      method: purchase ? 'PUT' : 'POST',
      body: JSON.stringify({
        supplierId: supplier,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
        receivedAt: fromLocalInput(receivedAt),
        lines: parsed.map((row) => ({
          inventoryItemId: row.line.itemId,
          ...(row.line.unitId ? { unitId: row.line.unitId } : {}),
          quantity: row.line.quantity.trim(),
          unitCostMinor: row.costMinor,
        })),
      }),
    }),
    onSuccess: onSaved,
  });
  const valid = Boolean(supplier) && complete && lines.length > 0 && !missingItems && !inventory.isLoading;
  return (
    <Modal
      title={purchase ? 'Correct purchase' : 'Record purchase'}
      description={purchase
        ? 'Fix quantities, prices or items of this invoice. The stock and the average unit cost are recalculated as if the corrected invoice had been received; sales already made keep their cost.'
        : 'Receiving stock adds it to Inventory and updates the average unit cost. It is shown as a purchase, not an expense.'}
      onClose={onClose}
      size="xl"
      footer={(
        <>
          <span className="me-auto text-sm">Invoice total: <strong>{money(total)}</strong></span>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : purchase ? 'Save correction' : 'Receive stock'}</Button>
        </>
      )}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Supplier">
            <Select value={supplier} onChange={(event) => setSupplier(event.target.value)}>
              <option value="">Choose supplier</option>
              {suppliers.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </Select>
          </Field>
          <Field label="Invoice / reference"><Input dir="auto" value={reference} onChange={(event) => setReference(event.target.value)} maxLength={100} placeholder="e.g. INV-1042" /></Field>
          <Field label="Received (Cairo time)"><Input type="datetime-local" value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} /></Field>
        </div>
        {inventory.isLoading && <Spinner label="Loading stock items…" />}
        <div className="space-y-2">
          <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_110px_130px_110px_36px] gap-2 px-1 text-[11px] font-semibold text-cafe-muted md:grid">
            <span>Stock item</span><span>Unit</span><span>Quantity</span><span>Price per unit (EGP)</span><span className="text-end">Line total</span><span />
          </div>
          {parsed.map((row, index) => {
            const item = items.find((candidate) => candidate.id === row.line.itemId);
            return (
              <div key={index} className="grid grid-cols-2 gap-2 rounded-xl border border-cafe-sand p-2 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_110px_130px_110px_36px] md:items-center md:border-0 md:p-0">
                <Select aria-label="Stock item" className="col-span-2 md:col-span-1" value={row.line.itemId} onChange={(event) => update(index, { itemId: event.target.value, unitId: '' })}>
                  <option value="">Choose item</option>
                  {items.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}{candidate.category ? ` · ${candidate.category}` : ''}</option>)}
                </Select>
                <Select aria-label="Unit" value={row.line.unitId} onChange={(event) => update(index, { unitId: event.target.value })} disabled={!item}>
                  <option value="">{item?.unit ?? 'Unit'}</option>
                  {item?.units.filter((unit) => unit.name !== item.unit).map((unit) => <option key={unit.id} value={unit.id}>{unit.name} (= {quantityText(unit.factorToBase)} {item.unit})</option>)}
                </Select>
                <Input aria-label="Quantity" inputMode="decimal" value={row.line.quantity} onChange={(event) => update(index, { quantity: event.target.value })} placeholder="Qty" className={row.line.quantity && !row.quantityOk ? 'border-red-400' : ''} />
                <Input aria-label="Price per unit" inputMode="decimal" value={row.line.unitPrice} onChange={(event) => update(index, { unitPrice: event.target.value })} placeholder="0.00" className={row.line.unitPrice && row.costMinor === null ? 'border-red-400' : ''} />
                <span className="text-end text-sm font-semibold">{row.totalMinor === null ? '—' : money(row.totalMinor)}</span>
                <Button size="sm" variant="ghost" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, i) => i !== index))}><X size={14} /></Button>
              </div>
            );
          })}
          <Button size="sm" variant="secondary" onClick={() => setLines((current) => [...current, emptyLine()])}><Plus size={14} /> Add line</Button>
        </div>
        <Field label="Notes"><Textarea dir="auto" rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} /></Field>
        {!complete && lines.some((line) => line.itemId || line.quantity || line.unitPrice) && <p className="text-xs text-amber-800">Every line needs an item, a quantity above zero and a price per unit.</p>}
        {missingItems > 0 && <p className="text-xs text-red-800">This purchase includes a stock item that was archived. Restore the item before correcting the purchase.</p>}
        {save.error && <ErrorMessage>{errorText(save.error)}</ErrorMessage>}
      </div>
    </Modal>
  );
}

function PurchaseTable({ purchases, hideSupplier = false, onEdit }: { purchases: Purchase[]; hideSupplier?: boolean; onEdit?: (purchase: Purchase) => void }) {
  return (
    <DataTable minWidth={hideSupplier ? 640 : 860}>
      <thead><tr><th>Received</th>{!hideSupplier && <th>Supplier</th>}<th>Reference</th><th>Items</th><th className="text-end">Total</th><th>By</th>{onEdit && <th><span className="sr-only">Actions</span></th>}</tr></thead>
      <tbody>
        {purchases.map((purchase) => {
          const items = purchase.lines.map((line) => `${line.inventoryItem.name} ${quantityText(line.quantity)} ${line.unitNameSnapshot}`).join(' · ');
          return (
            <tr key={purchase.id}>
              <td className="whitespace-nowrap">{dateTime(purchase.receivedAt)}</td>
              {!hideSupplier && <td><bdi className="font-medium">{purchase.supplier.name}</bdi></td>}
              <td><bdi>{purchase.reference ?? '—'}</bdi>{purchase.notes && <span className="block max-w-[200px] truncate text-[11px] text-cafe-muted" title={purchase.notes}>{purchase.notes}</span>}</td>
              <td className="max-w-[320px]"><bdi className="block truncate text-xs" title={items}>{items}</bdi></td>
              <td className="whitespace-nowrap text-end font-semibold">{money(purchase.totalMinor)}</td>
              <td>{purchase.user.displayName}</td>
              {onEdit && (
                <td><Button size="sm" variant="ghost" aria-label="Correct purchase" onClick={() => onEdit(purchase)}><Pencil size={14} /> Edit</Button></td>
              )}
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}

function PurchaseList({ suppliers }: { suppliers: Supplier[] }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState<Purchase | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const params = new URLSearchParams();
  if (supplierId) params.set('supplierId', supplierId);
  if (search.trim()) params.set('search', search.trim());
  if (from) params.set('from', businessDayBounds(from).from);
  if (to) params.set('to', businessDayBounds(to).to);
  const purchases = useQuery({
    queryKey: [...businessQueryKeys.purchases, params.toString()],
    queryFn: () => api<Purchase[]>(`/admin/purchases?${params}`),
    placeholderData: (previous) => previous,
  });
  const rows = purchases.data ?? [];
  return (
    <section className="mt-6">
      <SectionTitle title="Purchase history" description={`${rows.length} purchase(s) · ${money(rows.reduce((sum, purchase) => sum + purchase.totalMinor, 0))}${rows.length >= 500 ? ' · showing the latest 500' : ''}`} />
      <Card className="mb-3 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <SearchInput value={search} onChange={setSearch} placeholder="Reference, item or supplier" />
        <Select aria-label="Supplier" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
          <option value="">All suppliers</option>
          {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
        </Select>
        <Input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
        <Input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
      </Card>
      {purchases.error && <div className="mb-3"><ErrorMessage>{errorText(purchases.error)}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {!purchases.data && purchases.isLoading ? <Spinner label="Loading purchases…" /> : rows.length
          ? <PurchaseTable purchases={rows} onEdit={setEditing} />
          : <div className="p-5"><EmptyState title="No purchases found" detail="Record a purchase when a supplier delivers stock." /></div>}
      </Card>
      {editing && (
        <PurchaseForm
          suppliers={suppliers}
          supplierId={editing.supplier.id}
          purchase={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void refreshBusinessData(client, ['purchase', 'supplier']); }}
        />
      )}
    </section>
  );
}
