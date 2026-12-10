import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Save, X } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorMessage, Field, Input, PageTitle, SearchInput, Select } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { dateTime, money } from '../lib/format';

type Unit = { id: string; name: string; factorToBase: string };
type InventoryItem = {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  quantityOnHand: string;
  reorderThreshold: string;
  averageUnitCostMinor: string | null;
  units: Unit[];
};
type Category = { id: string; name: string };
type ProductOption = { id: string; name: string; priceAdjustmentMinor: number };
type ProductRecipeLine = {
  id: string;
  inventoryItemId: string;
  quantity: string;
  inventoryItem: { id: string; name: string; unit: string };
};
type Product = {
  id: string;
  name: string;
  sku: string | null;
  categoryId: string | null;
  basePriceMinor: number | null;
  directInventoryItemId: string | null;
  directStockQuantity: string;
  directInventoryItem: { id: string; name: string; unit: string; quantityOnHand: string } | null;
  active: boolean;
  category: Category | null;
  options: ProductOption[];
  recipe: ProductRecipeLine[];
};

function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'The request failed.';
}

function ErrorBox({ message }: { message: string }) {
  return message ? <ErrorMessage>{message}</ErrorMessage> : null;
}

export function ProductsPage() {
  const client = useQueryClient();
  const products = useQuery({ queryKey: businessQueryKeys.products, queryFn: () => api<Product[]>('/admin/products') });
  const categories = useQuery({ queryKey: businessQueryKeys.categories, queryFn: () => api<Category[]>('/admin/categories') });
  const inventory = useQuery({ queryKey: businessQueryKeys.inventory, queryFn: () => api<InventoryItem[]>('/admin/inventory') });
  const [selected, setSelected] = useState<Product | null>(null);
  const [directItemId, setDirectItemId] = useState('');
  const [options, setOptions] = useState<Array<{ name: string; priceAdjustment: string }>>([]);
  const [recipe, setRecipe] = useState<Array<{ inventoryItemId: string; unitId: string; quantity: string }>>([]);
  const [categoryName, setCategoryName] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'no-price' | 'no-cost'>('all');
  const [confirmToggle, setConfirmToggle] = useState<Product | null>(null);

  const clearEditor = () => {
    setSelected(null);
    setDirectItemId('');
    setOptions([]);
    setRecipe([]);
    (document.getElementById('product-form') as HTMLFormElement | null)?.reset();
    setError('');
  };

  const editProduct = (product: Product) => {
    setSuccess('');
    setSelected(product);
    setOptions(product.options.map((option) => ({
      name: option.name,
      priceAdjustment: String(option.priceAdjustmentMinor / 100),
    })));
    setRecipe(product.recipe.map((line) => ({
      inventoryItemId: line.inventoryItemId,
      unitId: '',
      quantity: line.quantity,
    })));
    const form = document.getElementById('product-form') as HTMLFormElement | null;
    if (form) {
      (form.elements.namedItem('name') as HTMLInputElement).value = product.name;
      (form.elements.namedItem('sku') as HTMLInputElement).value = product.sku ?? '';
      (form.elements.namedItem('categoryId') as HTMLSelectElement).value = product.categoryId ?? '';
      (form.elements.namedItem('basePrice') as HTMLInputElement).value = product.basePriceMinor === null
        ? ''
        : (product.basePriceMinor / 100).toFixed(2);
      const directStockQuantity = form.elements.namedItem('directStockQuantity') as HTMLInputElement | null;
      if (directStockQuantity) directStockQuantity.value = product.directStockQuantity;
    }
    setDirectItemId(product.directInventoryItemId ?? '');
    setError('');
  };

  const saveProduct = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setSuccess('');
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    const rawPrice = String(form.get('basePrice') ?? '').trim();
    const basePrice = rawPrice ? Number(rawPrice) : null;
    if (!name) {
      setError('Product name is required.');
      return;
    }
    if (rawPrice && (basePrice === null || !Number.isFinite(basePrice) || basePrice < 0)) {
      setError('Enter a valid price in EGP or leave it blank until confirmed.');
      return;
    }
    const wasEditing = Boolean(selected);
    setBusy(true);
    try {
      const body = {
        name,
        sku: String(form.get('sku')).trim() || null,
        categoryId: String(form.get('categoryId')) || null,
        basePriceMinor: basePrice === null ? null : Math.round(basePrice * 100),
        directInventoryItemId: directItemId || null,
        directStockQuantity: String(form.get('directStockQuantity') || '1'),
        options: options.filter((option) => option.name.trim()).map((option) => ({
          name: option.name.trim(),
          priceAdjustmentMinor: Math.round(Number(option.priceAdjustment || 0) * 100),
        })),
        recipe: recipe.filter((line) => line.inventoryItemId && line.quantity).map((line) => ({
          inventoryItemId: line.inventoryItemId,
          ...(line.unitId ? { unitId: line.unitId } : {}),
          quantity: line.quantity,
        })),
      };
      await api(selected ? `/admin/products/${selected.id}` : '/admin/products', {
        method: selected ? 'PATCH' : 'POST',
        body: JSON.stringify(body),
      });
      await refreshBusinessData(client, 'product');
      clearEditor();
      setSuccess(wasEditing ? 'Product changes saved.' : 'Product created.');
    } catch (submitError) {
      setError(errorText(submitError));
    } finally {
      setBusy(false);
    }
  };

  const saveCategory = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    try {
      await api('/admin/categories', { method: 'POST', body: JSON.stringify({ name: categoryName }) });
      setCategoryName('');
      await refreshBusinessData(client, 'category');
    } catch (submitError) {
      setError(errorText(submitError));
    }
  };

  const toggleProduct = async (product: Product) => {
    setError('');
    try {
      await api(`/admin/products/${product.id}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !product.active }),
      });
      await refreshBusinessData(client, 'product');
    } catch (submitError) {
      setError(errorText(submitError));
    }
  };

  const allItems = products.data ?? [];
  const term = search.trim().toLocaleLowerCase();
  const items = allItems.filter((product) => {
    if (categoryFilter === '__none' ? product.categoryId : categoryFilter && product.categoryId !== categoryFilter) return false;
    if (statusFilter === 'active' && !product.active) return false;
    if (statusFilter === 'inactive' && product.active) return false;
    if (statusFilter === 'no-price' && product.basePriceMinor !== null) return false;
    if (statusFilter === 'no-cost' && costStatus(product) !== 'none') return false;
    return !term || product.name.toLocaleLowerCase().includes(term)
      || (product.sku ?? '').toLocaleLowerCase().includes(term)
      || product.id.toLowerCase().startsWith(term);
  });
  return (
    <div>
      <PageTitle eyebrow="Menu administration" title="Products" description="Manage menu prices, options, categories and ingredient recipes." />
      {success && <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{success}</div>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-cafe-ink">Menu products</h2>
            <span className="text-xs text-cafe-muted">{items.length} of {allItems.length}</span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <SearchInput value={search} onChange={setSearch} placeholder="Search by name, SKU or ID" />
            <Select aria-label="Category filter" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
              <option value="">All categories</option>
              {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              <option value="__none">Uncategorized</option>
            </Select>
            <Select aria-label="Status filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}>
              <option value="all">Any status</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="no-price">Missing price</option>
              <option value="no-cost">No cost data</option>
            </Select>
          </div>
          {products.isError && <div className="mt-4"><ErrorBox message={errorText(products.error)} /></div>}
          {products.isLoading ? <p className="mt-4 text-sm text-cafe-muted">Loading products…</p> : items.length ? (
            <div className="mt-4 overflow-hidden rounded-xl border border-cafe-sand/70">
              <DataTable minWidth={720}>
                <thead><tr><th>Product</th><th>Category</th><th className="text-end">Price</th><th>Cost data</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {items.map((product) => {
                    const cost = costStatus(product);
                    return (
                      <tr key={product.id} className={selected?.id === product.id ? 'is-selected' : ''}>
                        <td><bdi className="font-medium">{product.name}</bdi><span className="block text-[11px] text-cafe-muted">{product.sku ? `${product.sku} · ` : ''}{product.options.length} options</span></td>
                        <td>{product.category?.name ?? <span className="text-cafe-muted">Uncategorized</span>}</td>
                        <td className="whitespace-nowrap text-end">{product.basePriceMinor === null ? <Badge tone="warning">Price not set</Badge> : money(product.basePriceMinor)}</td>
                        <td>{cost === 'recipe'
                          ? <span className="text-xs">Recipe · {product.recipe.length} item(s)</span>
                          : cost === 'direct'
                            ? <span className="text-xs">Stock: {product.directInventoryItem?.name}</span>
                            : <Badge tone="warning">No cost data</Badge>}</td>
                        <td><Badge tone={product.active ? 'success' : 'neutral'}>{product.active ? 'Active' : 'Inactive'}</Badge></td>
                        <td className="whitespace-nowrap text-end">
                          <Button size="sm" variant="secondary" onClick={() => editProduct(product)}>Edit</Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmToggle(product)}>{product.active ? 'Deactivate' : 'Activate'}</Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </DataTable>
            </div>
          ) : <div className="mt-4"><EmptyState title={allItems.length ? 'No products match these filters' : 'No products yet'} detail={allItems.length ? 'Clear the search or choose another category.' : "Add the cafe's menu products using the form."} /></div>}
          <form onSubmit={saveCategory} className="mt-6 flex max-w-lg items-end gap-3 border-t border-cafe-sand pt-5">
            <Field label="New category"><Input value={categoryName} onChange={(event) => setCategoryName(event.target.value)} maxLength={100} required placeholder="e.g. Hot drinks" /></Field>
            <Button type="submit" variant="secondary"><Plus size={16} /> Category</Button>
          </form>
        </Card>

        <Card className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold text-cafe-ink">{selected ? 'Edit product' : 'Add product'}</h2>
            {selected && <Button type="button" variant="ghost" size="sm" onClick={clearEditor}><X size={15} /> Cancel</Button>}
          </div>
          <form id="product-form" onSubmit={saveProduct} className="space-y-4">
            <ErrorBox message={error} />
            <Field label="Product name"><Input name="name" required maxLength={160} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="SKU (optional)"><Input name="sku" maxLength={64} /></Field>
              <Field label="Menu price (EGP) — optional"><Input name="basePrice" type="number" step="0.01" /></Field>
            </div>
            <Field label="Category">
              <Select name="categoryId"><option value="">No category</option>{(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</Select>
            </Field>
            <Field label="Direct-stock product (optional)">
              <Select name="directInventoryItemId" value={directItemId} onChange={(event) => {
                setDirectItemId(event.target.value);
                if (event.target.value) setRecipe([]);
              }}>
                <option value="">Not direct-stocked</option>{(inventory.data ?? []).map((item) => <option key={item.id} value={item.id}>{item.name} ({item.unit})</option>)}
              </Select>
            </Field>
            {directItemId && <Field label={`Base units consumed per sale (${inventory.data?.find((item) => item.id === directItemId)?.unit ?? 'unit'})`}>
              <Input name="directStockQuantity" type="number" min="0.001" step="0.001" defaultValue={selected?.directStockQuantity ?? '1'} required />
            </Field>}
            <div>
              <div className="mb-2 flex items-center justify-between"><span className="text-xs font-semibold">Options / add-ons</span><Button type="button" size="sm" variant="secondary" onClick={() => setOptions((current) => [...current, { name: '', priceAdjustment: '0' }])}><Plus size={14} /> Add</Button></div>
              <div className="space-y-2">
                {options.map((option, index) => <div className="grid grid-cols-[1fr_110px_auto] gap-2" key={index}>
                  <Input aria-label="Option name" placeholder="Large" value={option.name} onChange={(event) => setOptions((current) => current.map((item, i) => i === index ? { ...item, name: event.target.value } : item))} />
                  <Input aria-label="Price adjustment EGP" type="number" step="0.01" value={option.priceAdjustment} onChange={(event) => setOptions((current) => current.map((item, i) => i === index ? { ...item, priceAdjustment: event.target.value } : item))} />
                  <Button type="button" variant="ghost" size="sm" aria-label="Remove option" onClick={() => setOptions((current) => current.filter((_, i) => i !== index))}><X size={15} /></Button>
                </div>)}
              </div>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between"><span className="text-xs font-semibold">Recipe / stock ingredients</span><Button type="button" size="sm" variant="secondary" onClick={() => setRecipe((current) => [...current, { inventoryItemId: '', unitId: '', quantity: '1' }])}><Plus size={14} /> Add</Button></div>
              <div className="space-y-2">
                {recipe.map((line, index) => {
                  const item = inventory.data?.find((candidate) => candidate.id === line.inventoryItemId);
                  return <div className="grid grid-cols-[1fr_1fr_82px_auto] gap-2" key={index}>
                    <Select aria-label="Ingredient" value={line.inventoryItemId} onChange={(event) => setRecipe((current) => current.map((entry, i) => i === index ? { ...entry, inventoryItemId: event.target.value, unitId: '' } : entry))}>
                      <option value="">Ingredient</option>{(inventory.data ?? []).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
                    </Select>
                    <Select aria-label="Recipe unit" value={line.unitId} onChange={(event) => setRecipe((current) => current.map((entry, i) => i === index ? { ...entry, unitId: event.target.value } : entry))}>
                      <option value="">Base ({item?.unit ?? 'unit'})</option>{item?.units.filter((unit) => unit.name !== item.unit).map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                    </Select>
                    <Input aria-label="Recipe quantity" type="number" min="0.001" step="0.001" value={line.quantity} onChange={(event) => setRecipe((current) => current.map((entry, i) => i === index ? { ...entry, quantity: event.target.value } : entry))} />
                    <Button type="button" variant="ghost" size="sm" aria-label="Remove ingredient" onClick={() => setRecipe((current) => current.filter((_, i) => i !== index))}><X size={15} /></Button>
                  </div>;
                })}
              </div>
            </div>
            <p className="text-[11px] text-cafe-muted">Gross profit is only calculated for products with a recipe or a direct stock item whose stock has a unit price. Products without cost data are flagged in reports and never counted as profit.</p>
            <Button type="submit" disabled={busy || products.isLoading || inventory.isLoading}><Save size={16} />{busy ? 'Saving…' : selected ? 'Save changes' : 'Create product'}</Button>
          </form>
        </Card>
      </div>
      {confirmToggle && (
        <ConfirmDialog
          title={confirmToggle.active ? `Deactivate ${confirmToggle.name}?` : `Activate ${confirmToggle.name}?`}
          message={confirmToggle.active
            ? 'The product disappears from the Point of Sale. Past sales and reports keep it.'
            : 'The product appears on the Point of Sale again.'}
          confirmLabel={confirmToggle.active ? 'Deactivate' : 'Activate'}
          cancelLabel="Cancel"
          danger={confirmToggle.active}
          onConfirm={() => { const product = confirmToggle; setConfirmToggle(null); void toggleProduct(product); }}
          onCancel={() => setConfirmToggle(null)}
        />
      )}
    </div>
  );
}

function costStatus(product: Product): 'recipe' | 'direct' | 'none' {
  if (product.directInventoryItem) return 'direct';
  return product.recipe.length ? 'recipe' : 'none';
}

type AdminUser = { id: string; username: string; displayName: string; role: 'ADMIN' | 'CASHIER'; active: boolean; createdAt: string };

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const client = useQueryClient();
  const users = useQuery({ queryKey: businessQueryKeys.users, queryFn: () => api<AdminUser[]>('/admin/users') });
  const audits = useQuery({ queryKey: businessQueryKeys.audit, queryFn: () => api<Array<{ id: string; actor: { username: string; displayName: string } | null; action: string; entityType: string; entityId: string; occurredAt: string; details: unknown }>>('/admin/audit') });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetState, setResetState] = useState({ password: '', confirmation: '', backupConfirmed: false, clearOfflineData: false });
  const [resetMessage, setResetMessage] = useState('');

  const createUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    setError('');
    setBusy(true);
    try {
      const form = new FormData(formElement);
      await api('/admin/users', { method: 'POST', body: JSON.stringify({
        username: form.get('username'),
        displayName: form.get('displayName'),
        password: form.get('password'),
        role: form.get('role'),
      }) });
      formElement.reset();
      await refreshBusinessData(client, 'user');
    } catch (submitError) {
      setError(errorText(submitError));
    } finally {
      setBusy(false);
    }
  };
  const setActive = async (entry: AdminUser) => {
    setError('');
    try {
      await api(`/admin/users/${entry.id}/active`, { method: 'PATCH', body: JSON.stringify({ active: !entry.active }) });
      await refreshBusinessData(client, 'user');
    } catch (submitError) {
      setError(errorText(submitError));
    }
  };
  const updateUser = async (event: FormEvent<HTMLFormElement>, entry: AdminUser) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    setError('');
    try {
      const form = new FormData(formElement);
      const password = String(form.get('password'));
      await api(`/admin/users/${entry.id}`, { method: 'PATCH', body: JSON.stringify({
        displayName: form.get('displayName'),
        role: form.get('role'),
        ...(password ? { password } : {}),
      }) });
      formElement.reset();
      await refreshBusinessData(client, 'user');
    } catch (submitError) {
      setError(errorText(submitError));
    }
  };
  const resetBusinessData = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setResetMessage('');
    if (resetState.confirmation !== 'RESET BUSINESS DATA' || !resetState.backupConfirmed || !resetState.clearOfflineData) {
      setError('Verify the backup acknowledgement, offline-data policy, and exact confirmation phrase before resetting.');
      return;
    }
    setBusy(true);
    try {
      await api('/admin/reset-business-data', {
        method: 'POST',
        body: JSON.stringify({ password: resetState.password, confirmation: resetState.confirmation, backupConfirmed: true, offlinePolicyAccepted: true }),
      });
      await refreshBusinessData(client, 'reset');
      setResetState({ password: '', confirmation: '', backupConfirmed: false, clearOfflineData: false });
      setResetMessage('Business/test transactions were reset. Users, products, suppliers, inventory configuration, and administrator access were preserved.');
    } catch (resetError) {
      setError(errorText(resetError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageTitle eyebrow="Access management" title="Users & audit" description="Manage administrator and cashier accounts. Deactivated accounts retain their historical records." />
      <ErrorBox message={error || (users.isError ? errorText(users.error) : '')} />
      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="overflow-x-auto p-5">
          <h2 className="font-semibold">User accounts</h2>
          {users.isLoading ? <p className="mt-4 text-sm text-cafe-muted">Loading users…</p> : (
            <table className="mt-4 w-full min-w-[760px] text-left text-sm">
              <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Account</th><th>Role</th><th>Status</th><th>Update account</th><th /></tr></thead>
              <tbody className="divide-y divide-cafe-sand/70">{(users.data ?? []).map((entry) => <tr key={entry.id} className="align-top">
                <td className="py-3"><strong>{entry.displayName}</strong><span className="block text-xs text-cafe-muted">@{entry.username} · {dateTime(entry.createdAt)}</span></td>
                <td><Badge tone={entry.role === 'ADMIN' ? 'warning' : 'neutral'}>{entry.role}</Badge></td>
                <td><Badge tone={entry.active ? 'success' : 'danger'}>{entry.active ? 'Active' : 'Deactivated'}</Badge></td>
                <td><form className="grid grid-cols-3 gap-2" onSubmit={(event) => void updateUser(event, entry)}>
                  <Input name="displayName" aria-label="Display name" defaultValue={entry.displayName} required />
                  <Select name="role" aria-label="Role" defaultValue={entry.role} disabled={entry.id === currentUser?.id}><option value="CASHIER">Cashier</option><option value="ADMIN">Administrator</option></Select>
                  <Input name="password" aria-label="New password" placeholder="New password (12+)" minLength={12} type="password" />
                  <Button size="sm" type="submit" variant="secondary" className="col-span-3">Save user changes</Button>
                </form></td>
                <td><Button size="sm" variant={entry.active ? 'danger' : 'secondary'} disabled={entry.id === currentUser?.id} onClick={() => void setActive(entry)}>{entry.active ? 'Deactivate' : 'Reactivate'}</Button></td>
              </tr>)}</tbody>
            </table>
          )}
        </Card>
        <Card className="p-5">
          <h2 className="mb-4 font-semibold">Add account</h2>
          <form className="space-y-3" onSubmit={createUser}>
            <Field label="Display name"><Input name="displayName" required maxLength={120} /></Field>
            <Field label="Username"><Input name="username" required minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" /></Field>
            <Field label="Initial password (at least 12 characters)"><Input name="password" type="password" required minLength={12} maxLength={200} /></Field>
            <Field label="Role"><Select name="role"><option value="CASHIER">Cashier</option><option value="ADMIN">Administrator</option></Select></Field>
            <Button type="submit" disabled={busy}>Create account</Button>
          </form>
        </Card>
      </div>

      <Card className="mt-5 border-red-300 p-5">
        <h2 className="font-semibold text-red-900">Destructive maintenance</h2>
        <p className="mt-2 text-sm text-red-800">Reset Business Data permanently removes sales, receipts, historical return records, expenses, purchases, shifts, and stock movements. Existing audit history and offline synchronization tombstones are retained so the reset remains traceable and invalidated events cannot be re-imported. Users, passwords, roles, product catalog, suppliers, inventory configuration, and application settings remain.</p>
        <p className="mt-2 text-xs text-red-800">The backup checkbox is an acknowledgement only; the application does not verify a backup. Create and verify a PostgreSQL backup outside the application. Pending offline records are not automatically deleted: review/export them separately before reset, then treat them as invalidated if they were test data.</p>
        <form className="mt-4 grid max-w-2xl gap-3" onSubmit={(event) => void resetBusinessData(event)}>
          <Field label="Current administrator password"><Input type="password" value={resetState.password} onChange={(e) => setResetState({ ...resetState, password: e.target.value })} required /></Field>
          <Field label="Type RESET BUSINESS DATA"><Input value={resetState.confirmation} onChange={(e) => setResetState({ ...resetState, confirmation: e.target.value })} required /></Field>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={resetState.backupConfirmed} onChange={(e) => setResetState({ ...resetState, backupConfirmed: e.target.checked })} /> I created and verified a backup and understand this reset cannot be undone without it.</label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={resetState.clearOfflineData} onChange={(e) => setResetState({ ...resetState, clearOfflineData: e.target.checked })} /> I reviewed the offline-data policy: pending local records will not be silently deleted, and invalidated test events must not be re-imported.</label>
          <Button type="submit" variant="danger" disabled={busy}>Reset business data</Button>
        </form>
        {resetMessage && <div role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{resetMessage}</div>}
      </Card>

      <Card className="mt-5 overflow-x-auto p-5">
        <div className="flex items-center justify-between"><h2 className="font-semibold">Recent audit events</h2><Button size="sm" variant="ghost" onClick={() => void audits.refetch()}><RotateCcw size={14} /> Refresh</Button></div>
        {audits.isError ? <div className="mt-4"><ErrorBox message={errorText(audits.error)} /></div> : audits.isLoading ? <p className="mt-3 text-sm text-cafe-muted">Loading audit history…</p> : audits.data?.length ? (
          <table className="mt-3 w-full min-w-[650px] text-left text-sm">
            <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">When</th><th>Actor</th><th>Action</th><th>Record</th></tr></thead>
            <tbody className="divide-y divide-cafe-sand/70">{audits.data.map((event) => <tr key={event.id}><td className="py-2 whitespace-nowrap">{dateTime(event.occurredAt)}</td><td>{event.actor ? <>{event.actor.displayName} <span className="text-cafe-muted">(@{event.actor.username})</span></> : 'System'}</td><td>{event.action}</td><td>{event.entityType} · {event.entityId.slice(0, 8)}</td></tr>)}</tbody>
          </table>
        ) : <p className="mt-3 text-sm text-cafe-muted">No audit events recorded yet.</p>}
      </Card>
    </div>
  );
}
