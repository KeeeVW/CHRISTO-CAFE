import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Boxes, History, PackageX, Pencil, Plus, SlidersHorizontal } from 'lucide-react';
import { INVENTORY_UNITS } from '@christo-cafe/contracts';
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
  SectionTitle,
  SegmentedControl,
  Select,
  Spinner,
  Textarea,
} from '../components/ui';
import { api } from '../lib/api';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { businessDayBounds, dateTime, money } from '../lib/format';
import { parseAmountMinor } from './expenses-page';

type Unit = { id: string; name: string; factorToBase: string };
export type StockItem = {
  id: string;
  name: string;
  category: string | null;
  notes: string | null;
  unit: string;
  quantityOnHand: string;
  reorderThreshold: string;
  averageUnitCostMinor: string | null;
  units: Unit[];
  status: 'OK' | 'LOW' | 'OUT';
  totalValueMinor: number | null;
  lastUpdatedAt: string;
};
type MovementType = 'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT';
type HistoryRow = {
  id: string;
  occurredAt: string;
  source: 'PURCHASE' | 'SALE' | 'ADJUSTMENT' | 'STOCK_IN' | 'STOCK_OUT';
  quantityDelta: string;
  unitCostMinor: string | null;
  valueMinor: number | null;
  reason: string | null;
  inventoryItem: { id: string; name: string; unit: string; category: string | null };
  user: { displayName: string; username: string };
};
type HistoryResponse = { records: HistoryRow[]; pagination: { page: number; pageSize: number; total: number } };

const SOURCE_LABEL: Record<HistoryRow['source'], string> = {
  PURCHASE: 'Supplier purchase',
  SALE: 'Used by sale',
  ADJUSTMENT: 'Adjustment',
  STOCK_IN: 'Stock in',
  STOCK_OUT: 'Stock out',
};
const STATUS_BADGE: Record<StockItem['status'], { tone: 'success' | 'warning' | 'danger'; label: string }> = {
  OK: { tone: 'success', label: 'In stock' },
  LOW: { tone: 'warning', label: 'Low stock' },
  OUT: { tone: 'danger', label: 'Out of stock' },
};
const HISTORY_PAGE_SIZE = 30;

function quantityText(value: string | number): string {
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'The request failed.';
}

export function InventoryPage() {
  const client = useQueryClient();
  const inventory = useQuery({ queryKey: businessQueryKeys.inventory, queryFn: () => api<StockItem[]>('/admin/inventory') });
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<'ALL' | StockItem['status']>('ALL');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<StockItem | null>(null);
  const [moving, setMoving] = useState<{ item: StockItem; type: MovementType } | null>(null);
  const [historyItemId, setHistoryItemId] = useState('');

  const items = inventory.data ?? [];
  const categories = useMemo(() => [...new Set(items.map((item) => item.category).filter((value): value is string => Boolean(value)))].sort(), [items]);
  const visible = items.filter((item) => {
    if (status !== 'ALL' && item.status !== status) return false;
    if (category === '__none' ? item.category : category && item.category !== category) return false;
    const term = search.trim().toLocaleLowerCase();
    return !term || `${item.name} ${item.category ?? ''} ${item.notes ?? ''}`.toLocaleLowerCase().includes(term);
  });
  const totals = {
    value: items.reduce((sum, item) => sum + (item.totalValueMinor ?? 0), 0),
    unpriced: items.filter((item) => item.totalValueMinor === null).length,
    low: items.filter((item) => item.status === 'LOW').length,
    out: items.filter((item) => item.status === 'OUT').length,
  };
  const refresh = () => void refreshBusinessData(client, 'inventory');

  return (
    <div>
      <PageTitle
        eyebrow="Stock control"
        title="Inventory"
        description="What is in stock, what it is worth and every movement in or out. Suppliers and purchase invoices live under Suppliers & purchases."
        actions={<Button onClick={() => setAdding(true)}><Plus size={16} /> Add item</Button>}
      />
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Stock items" value={items.length.toLocaleString('en-US')} icon={<Boxes size={16} />} />
        <KpiCard label="Stock value" value={money(totals.value)} detail={totals.unpriced ? `${totals.unpriced} item(s) without a unit price are not valued` : 'At weighted-average unit cost'} />
        <KpiCard label="Low stock" value={String(totals.low)} tone={totals.low ? 'warning' : 'neutral'} icon={<AlertTriangle size={16} />} detail="At or below the reorder level" />
        <KpiCard label="Out of stock" value={String(totals.out)} tone={totals.out ? 'negative' : 'neutral'} icon={<PackageX size={16} />} />
      </div>

      <Card className="mb-4 flex flex-wrap items-center gap-3 p-4">
        <SearchInput className="min-w-[220px] flex-1" value={search} onChange={setSearch} placeholder="Search items, categories or notes" />
        <Select aria-label="Category" className="w-auto" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">All categories</option>
          {categories.map((name) => <option key={name} value={name}>{name}</option>)}
          <option value="__none">Uncategorized</option>
        </Select>
        <SegmentedControl label="Status" value={status} onChange={setStatus} options={[{ value: 'ALL', label: 'All' }, { value: 'OK', label: 'In stock' }, { value: 'LOW', label: 'Low' }, { value: 'OUT', label: 'Out' }]} />
      </Card>

      {inventory.error && <div className="mb-4"><ErrorMessage>{errorText(inventory.error)}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {inventory.isLoading ? <Spinner label="Loading inventory…" /> : visible.length ? (
          <DataTable minWidth={1120}>
            <thead>
              <tr>
                <th>Item</th><th>Category</th><th className="text-end">Quantity</th><th>Unit</th><th className="text-end">Unit cost</th>
                <th className="text-end">Total value</th><th>Last updated</th><th>Status</th><th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => (
                <tr key={item.id}>
                  <td><bdi className="font-medium">{item.name}</bdi>{item.notes && <span className="block max-w-[240px] truncate text-[11px] text-cafe-muted" title={item.notes}>{item.notes}</span>}</td>
                  <td>{item.category ? <bdi>{item.category}</bdi> : <span className="text-cafe-muted">—</span>}</td>
                  <td className="whitespace-nowrap text-end font-semibold">{quantityText(item.quantityOnHand)}</td>
                  <td>{item.unit}</td>
                  <td className="whitespace-nowrap text-end">{item.averageUnitCostMinor === null ? <Badge tone="warning">No price</Badge> : money(Math.round(Number(item.averageUnitCostMinor)))}</td>
                  <td className="whitespace-nowrap text-end">{item.totalValueMinor === null ? '—' : money(item.totalValueMinor)}</td>
                  <td className="whitespace-nowrap text-xs">{dateTime(item.lastUpdatedAt)}</td>
                  <td><Badge tone={STATUS_BADGE[item.status].tone}>{STATUS_BADGE[item.status].label}</Badge></td>
                  <td>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" title="Stock in" aria-label={`Stock in ${item.name}`} onClick={() => setMoving({ item, type: 'STOCK_IN' })}><ArrowDownToLine size={14} /></Button>
                      <Button size="sm" variant="ghost" title="Stock out" aria-label={`Stock out ${item.name}`} onClick={() => setMoving({ item, type: 'STOCK_OUT' })}><ArrowUpFromLine size={14} /></Button>
                      <Button size="sm" variant="ghost" title="Adjust (count)" aria-label={`Adjust ${item.name}`} onClick={() => setMoving({ item, type: 'ADJUSTMENT' })}><SlidersHorizontal size={14} /></Button>
                      <Button size="sm" variant="ghost" title="History" aria-label={`History of ${item.name}`} onClick={() => { setHistoryItemId(item.id); document.getElementById('stock-history')?.scrollIntoView({ behavior: 'smooth' }); }}><History size={14} /></Button>
                      <Button size="sm" variant="ghost" title="Edit" aria-label={`Edit ${item.name}`} onClick={() => setEditing(item)}><Pencil size={14} /></Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : <div className="p-5"><EmptyState title={items.length ? 'No items match these filters' : 'No stock items yet'} detail={items.length ? 'Clear the search or choose another category.' : 'Add ingredients and packaged goods with Add item.'} /></div>}
      </Card>

      <StockHistory items={items} itemId={historyItemId} onItemChange={setHistoryItemId} />

      {adding && <AddItemModal categories={categories} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); refresh(); }} />}
      {editing && <EditItemModal item={editing} categories={categories} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
      {moving && <MovementModal item={moving.item} initialType={moving.type} onClose={() => setMoving(null)} onSaved={() => { setMoving(null); refresh(); }} />}
    </div>
  );
}

function CategoryInput({ value, onChange, categories }: { value: string; onChange: (value: string) => void; categories: string[] }) {
  return (
    <>
      <Input dir="auto" list="inventory-categories" value={value} onChange={(event) => onChange(event.target.value)} maxLength={80} placeholder="e.g. Dairy, Coffee beans, Packaging" />
      <datalist id="inventory-categories">{categories.map((name) => <option key={name} value={name} />)}</datalist>
    </>
  );
}

function AddItemModal({ categories, onClose, onSaved }: { categories: string[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: '', category: '', quantity: '0', unit: 'piece', unitPrice: '', threshold: '0', notes: '' });
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const unitCostMinor = form.unitPrice.trim() ? parseAmountMinor(form.unitPrice) : null;
  const priceInvalid = Boolean(form.unitPrice.trim()) && unitCostMinor === null;
  const quantityInvalid = !/^\d+(\.\d{1,3})?$/.test(form.quantity.trim());
  const save = useMutation({
    mutationFn: () => api('/admin/inventory/items', {
      method: 'POST',
      body: JSON.stringify({
        name: form.name.trim(),
        category: form.category.trim() || null,
        quantity: form.quantity.trim(),
        unit: form.unit,
        unitCostMinor,
        reorderThreshold: form.threshold.trim() || '0',
        notes: form.notes.trim() || null,
      }),
    }),
    onSuccess: onSaved,
  });
  const valid = form.name.trim() && !priceInvalid && !quantityInvalid;
  const value = unitCostMinor !== null && !quantityInvalid ? Math.round(unitCostMinor * Number(form.quantity)) : null;
  return (
    <Modal title="Add stock item" description="The opening quantity is recorded as a Stock in movement." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Add item'}</Button></>}>
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); if (valid) save.mutate(); }}>
        <div className="sm:col-span-2"><Field label="Item name"><Input dir="auto" autoFocus value={form.name} onChange={(event) => set('name')(event.target.value)} maxLength={160} placeholder="e.g. Full-cream milk / لبن" /></Field></div>
        <div className="sm:col-span-2"><Field label="Category"><CategoryInput value={form.category} onChange={set('category')} categories={categories} /></Field></div>
        <Field label="Quantity in stock now" error={quantityInvalid ? 'Use a number with up to 3 decimals' : undefined}><Input inputMode="decimal" value={form.quantity} onChange={(event) => set('quantity')(event.target.value)} /></Field>
        <Field label="Unit">
          <Select value={form.unit} onChange={(event) => set('unit')(event.target.value)}>
            {INVENTORY_UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
          </Select>
        </Field>
        <Field label={`Unit price (EGP per ${form.unit})`} error={priceInvalid ? 'Enter a price such as 42.50' : undefined}><Input inputMode="decimal" value={form.unitPrice} onChange={(event) => set('unitPrice')(event.target.value)} placeholder="Optional" /></Field>
        <Field label={`Low-stock level (${form.unit})`}><Input inputMode="decimal" value={form.threshold} onChange={(event) => set('threshold')(event.target.value)} /></Field>
        <div className="sm:col-span-2"><Field label="Notes"><Textarea dir="auto" rows={2} maxLength={500} value={form.notes} onChange={(event) => set('notes')(event.target.value)} /></Field></div>
        {value !== null && <p className="text-xs text-cafe-muted sm:col-span-2">Opening stock value: <strong>{money(value)}</strong></p>}
        {!form.unitPrice.trim() && <p className="text-xs text-amber-800 sm:col-span-2">Without a unit price, products made from this item cannot show gross profit until a priced Stock in or supplier purchase is recorded.</p>}
        {save.error && <div className="sm:col-span-2"><ErrorMessage>{errorText(save.error)}</ErrorMessage></div>}
      </form>
    </Modal>
  );
}

function EditItemModal({ item, categories, onClose, onSaved }: { item: StockItem; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const initialCost = item.averageUnitCostMinor === null ? '' : (Number(item.averageUnitCostMinor) / 100).toFixed(2);
  const [form, setForm] = useState({ name: item.name, category: item.category ?? '', threshold: item.reorderThreshold, notes: item.notes ?? '', unitCost: initialCost });
  const [confirmArchive, setConfirmArchive] = useState(false);
  const costChanged = form.unitCost.trim() !== initialCost;
  const unitCostMinor = form.unitCost.trim() ? parseAmountMinor(form.unitCost) : null;
  const costInvalid = costChanged && Boolean(form.unitCost.trim()) && unitCostMinor === null;
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/admin/inventory/${item.id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: onSaved,
  });
  return (
    <Modal title={`Edit ${item.name}`} description="Quantities change only through Stock in, Stock out or Adjustment so every change is in the history." onClose={onClose}
      footer={(
        <>
          <Button variant="ghost" className="me-auto text-red-700" onClick={() => setConfirmArchive(true)}>Archive item</Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!form.name.trim() || costInvalid || save.isPending} onClick={() => save.mutate({
            name: form.name.trim(),
            category: form.category.trim() || null,
            reorderThreshold: form.threshold.trim() || '0',
            notes: form.notes.trim() || null,
            ...(costChanged ? { unitCostMinor } : {}),
          })}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>
        </>
      )}>
      <div className="grid gap-4">
        <Field label="Item name"><Input dir="auto" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} maxLength={160} /></Field>
        <Field label="Category"><CategoryInput value={form.category} onChange={(category) => setForm({ ...form, category })} categories={categories} /></Field>
        <Field label={`Low-stock level (${item.unit})`}><Input inputMode="decimal" value={form.threshold} onChange={(event) => setForm({ ...form, threshold: event.target.value })} /></Field>
        <Field label={`Purchase price (EGP per ${item.unit})`} error={costInvalid ? 'Enter a price such as 42.50' : undefined}>
          <Input inputMode="decimal" value={form.unitCost} onChange={(event) => setForm({ ...form, unitCost: event.target.value })} placeholder="Not set" />
        </Field>
        {costChanged && <p className="-mt-2 text-xs text-cafe-muted">The new price is used for the cost (and gross profit) of sales from now on. Past sales keep the cost they were sold with.</p>}
        <Field label="Notes"><Textarea dir="auto" rows={2} maxLength={500} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></Field>
        {save.error && <ErrorMessage>{errorText(save.error)}</ErrorMessage>}
      </div>
      {confirmArchive && (
        <ConfirmDialog
          title={`Archive ${item.name}?`}
          message="The item disappears from the stock list. Its movement history is kept. Items still used by an active product's recipe cannot be archived."
          confirmLabel="Archive item"
          cancelLabel="Keep item"
          danger
          busy={save.isPending}
          onConfirm={() => { setConfirmArchive(false); save.mutate({ active: false }); }}
          onCancel={() => setConfirmArchive(false)}
        />
      )}
    </Modal>
  );
}

function MovementModal({ item, initialType, onClose, onSaved }: { item: StockItem; initialType: MovementType; onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState<MovementType>(initialType);
  const [unitId, setUnitId] = useState(item.units.find((unit) => unit.name === item.unit)?.id ?? '');
  const [quantity, setQuantity] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [notes, setNotes] = useState('');
  const unit = item.units.find((candidate) => candidate.id === unitId) ?? { name: item.unit, factorToBase: '1' };
  const entered = Number(quantity);
  const quantityValid = /^\d+(\.\d{1,3})?$/.test(quantity.trim()) && (type === 'ADJUSTMENT' ? entered >= 0 : entered > 0);
  const base = quantityValid ? entered * Number(unit.factorToBase) : null;
  const current = Number(item.quantityOnHand);
  const after = base === null ? null : type === 'STOCK_IN' ? current + base : type === 'STOCK_OUT' ? current - base : base;
  const unitCostMinor = unitPrice.trim() ? parseAmountMinor(unitPrice) : null;
  const priceInvalid = type === 'STOCK_IN' && Boolean(unitPrice.trim()) && unitCostMinor === null;
  const save = useMutation({
    mutationFn: () => api('/admin/inventory/stock-movements', {
      method: 'POST',
      body: JSON.stringify({
        inventoryItemId: item.id,
        type,
        ...(unitId ? { unitId } : {}),
        quantity: quantity.trim(),
        unitCostMinor: type === 'STOCK_IN' ? unitCostMinor : null,
        notes: notes.trim() || null,
      }),
    }),
    onSuccess: onSaved,
  });
  const valid = quantityValid && !priceInvalid && (after === null || after >= 0) && (type !== 'ADJUSTMENT' || notes.trim().length > 0);
  return (
    <Modal title={item.name} description={`In stock now: ${quantityText(item.quantityOnHand)} ${item.unit}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Record movement'}</Button></>}>
      <div className="grid gap-4">
        <SegmentedControl label="Movement type" value={type} onChange={setType} options={[{ value: 'STOCK_IN', label: 'Stock in' }, { value: 'STOCK_OUT', label: 'Stock out' }, { value: 'ADJUSTMENT', label: 'Adjustment (count)' }]} />
        <p className="text-xs text-cafe-muted">
          {type === 'STOCK_IN' && 'Stock that arrived without a supplier invoice (e.g. brought from the owner’s store). For supplier deliveries use Suppliers & purchases.'}
          {type === 'STOCK_OUT' && 'Stock that left without a sale: waste, spoilage, staff use. Sales deduct stock automatically.'}
          {type === 'ADJUSTMENT' && 'Enter the quantity you counted. The difference is recorded as an adjustment.'}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={type === 'ADJUSTMENT' ? 'Counted quantity' : 'Quantity'} error={quantity && !quantityValid ? 'Use a positive number with up to 3 decimals' : undefined}>
            <Input autoFocus inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
          </Field>
          <Field label="Unit">
            <Select value={unitId} onChange={(event) => setUnitId(event.target.value)}>
              {item.units.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}{candidate.name === item.unit ? '' : ` (= ${quantityText(candidate.factorToBase)} ${item.unit})`}</option>)}
            </Select>
          </Field>
          {type === 'STOCK_IN' && (
            <Field label={`Unit price (EGP per ${unit.name}) — optional`} error={priceInvalid ? 'Enter a price such as 42.50' : undefined}>
              <Input inputMode="decimal" value={unitPrice} onChange={(event) => setUnitPrice(event.target.value)} />
            </Field>
          )}
          <div className={type === 'STOCK_IN' ? '' : 'sm:col-span-2'}>
            <Field label={type === 'ADJUSTMENT' ? 'Reason (required)' : 'Notes'}><Input dir="auto" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} placeholder={type === 'STOCK_OUT' ? 'e.g. Spoiled' : type === 'ADJUSTMENT' ? 'e.g. Weekly count' : ''} /></Field>
          </div>
        </div>
        {after !== null && (
          <p className={`rounded-xl px-3 py-2 text-sm ${after < 0 ? 'bg-red-50 text-red-800' : 'bg-cafe-cream'}`}>
            After this movement: <strong>{quantityText(after)} {item.unit}</strong>{after < 0 && ' — not enough stock'}
          </p>
        )}
        {type === 'STOCK_IN' && unitCostMinor !== null && <p className="text-xs text-cafe-muted">The unit price updates the weighted-average cost used for cost of goods sold. It is counted as a stock purchase, never as an expense.</p>}
        {save.error && <ErrorMessage>{errorText(save.error)}</ErrorMessage>}
      </div>
    </Modal>
  );
}

function StockHistory({ items, itemId, onItemChange }: { items: StockItem[]; itemId: string; onItemChange: (id: string) => void }) {
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), pageSize: String(HISTORY_PAGE_SIZE) });
  if (itemId) params.set('itemId', itemId);
  if (type) params.set('type', type);
  // Dates are business days (08:00 → 08:00 Cairo), the same as every other report.
  if (from) params.set('from', businessDayBounds(from).from);
  if (to) params.set('to', businessDayBounds(to).to);
  const history = useQuery({
    queryKey: [...businessQueryKeys.movements, params.toString()],
    queryFn: () => api<HistoryResponse>(`/admin/inventory/history?${params}`),
    placeholderData: (previous) => previous,
  });
  const reset = (fn: () => void) => { fn(); setPage(1); };
  const data = history.data;
  return (
    <section id="stock-history" className="mt-6 scroll-mt-4">
      <SectionTitle title="Stock movement history" description="Purchases, sales usage, stock in/out and adjustments, newest first." />
      <Card className="mb-3 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Select aria-label="Item" value={itemId} onChange={(event) => reset(() => onItemChange(event.target.value))}>
          <option value="">All items</option>
          {items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        <Select aria-label="Movement type" value={type} onChange={(event) => reset(() => setType(event.target.value))}>
          <option value="">All movement types</option>
          {Object.entries(SOURCE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(event) => reset(() => setFrom(event.target.value))} />
        <Input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(event) => reset(() => setTo(event.target.value))} />
      </Card>
      {history.error && <div className="mb-3"><ErrorMessage>{errorText(history.error)}</ErrorMessage></div>}
      <Card className="overflow-hidden">
        {!data && history.isLoading ? <Spinner label="Loading history…" /> : data?.records.length ? (
          <>
            <DataTable minWidth={900}>
              <thead><tr><th>Date</th><th>Item</th><th>Type</th><th className="text-end">Change</th><th className="text-end">Value</th><th>Notes</th><th>By</th></tr></thead>
              <tbody>
                {data.records.map((row) => {
                  const delta = Number(row.quantityDelta);
                  return (
                    <tr key={row.id}>
                      <td className="whitespace-nowrap">{dateTime(row.occurredAt)}</td>
                      <td><bdi className="font-medium">{row.inventoryItem.name}</bdi></td>
                      <td><Badge tone={delta >= 0 ? 'success' : row.source === 'SALE' ? 'neutral' : 'warning'}>{SOURCE_LABEL[row.source] ?? row.source}</Badge></td>
                      <td className={`whitespace-nowrap text-end font-semibold ${delta < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{delta > 0 ? '+' : ''}{quantityText(delta)} {row.inventoryItem.unit}</td>
                      <td className="whitespace-nowrap text-end">{row.valueMinor === null ? '—' : money(row.valueMinor)}</td>
                      <td className="max-w-[260px]"><bdi className="block truncate" title={row.reason ?? ''}>{row.reason ?? '—'}</bdi></td>
                      <td>{row.user.displayName}</td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
            <Pagination page={page} pageSize={HISTORY_PAGE_SIZE} total={data.pagination.total} onPage={setPage}
              labels={{ previous: 'Previous', next: 'Next', summary: `Page ${page} of ${Math.max(1, Math.ceil(data.pagination.total / HISTORY_PAGE_SIZE))} · ${data.pagination.total} movements` }} />
          </>
        ) : <div className="p-5"><EmptyState title="No movements found" detail="Try another item, type or date range." /></div>}
      </Card>
    </section>
  );
}
