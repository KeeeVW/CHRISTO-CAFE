import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Save, X } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Badge, Button, Card, EmptyState, ErrorMessage, Field, Input, PageTitle, Select } from '../components/ui';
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
type Supplier = { id: string; name: string; phone: string | null; active: boolean };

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

  const items = products.data ?? [];
  return (
    <div>
      <PageTitle eyebrow="Menu administration" title="Products" description="Manage menu prices, options, categories and ingredient recipes." />
      {success && <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{success}</div>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
        <Card className="p-5">
          <h2 className="font-semibold text-cafe-ink">Menu products</h2>
          {products.isError && <div className="mt-4"><ErrorBox message={errorText(products.error)} /></div>}
          {products.isLoading ? <p className="mt-4 text-sm text-cafe-muted">Loading products…</p> : items.length ? (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-sm">
                <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Product</th><th>Category</th><th>Price</th><th>Status</th><th /></tr></thead>
                <tbody className="divide-y divide-cafe-sand/70">
                  {items.map((product) => (
                    <tr key={product.id}>
                      <td className="py-3 font-medium">{product.name}<span className="block text-xs text-cafe-muted">{product.options.length} options · {product.directInventoryItem ? `direct stock: ${product.directInventoryItem.name}` : `${product.recipe.length} recipe items`}</span></td>
                      <td>{product.category?.name ?? '—'}</td>
                      <td>{product.basePriceMinor === null ? 'Price not set' : money(product.basePriceMinor)}</td>
                      <td><Badge tone={product.active ? 'success' : 'neutral'}>{product.active ? 'Active' : 'Inactive'}</Badge></td>
                      <td className="space-x-1 text-right">
                        <Button size="sm" variant="secondary" onClick={() => editProduct(product)}>Edit</Button>
                        <Button size="sm" variant="ghost" onClick={() => void toggleProduct(product)}>{product.active ? 'Deactivate' : 'Activate'}</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="mt-4"><EmptyState title="No products yet" detail="Add the cafe's menu products using the form." /></div>}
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
            <Button type="submit" disabled={busy || products.isLoading || inventory.isLoading}><Save size={16} />{busy ? 'Saving…' : selected ? 'Save changes' : 'Create product'}</Button>
          </form>
        </Card>
      </div>
    </div>
  );
}

export function InventoryPage() {
  const client = useQueryClient();
  const inventory = useQuery({ queryKey: businessQueryKeys.inventory, queryFn: () => api<InventoryItem[]>('/admin/inventory') });
  const suppliers = useQuery({ queryKey: businessQueryKeys.suppliers, queryFn: () => api<Supplier[]>('/admin/suppliers') });
  const purchases = useQuery({ queryKey: businessQueryKeys.purchases, queryFn: () => api<Array<{ id: string; reference: string | null; receivedAt: string; supplier: { name: string }; lines: Array<{ quantity: string; unitNameSnapshot: string; unitCostMinor: string; inventoryItem: { name: string; unit: string } }> }>>('/admin/purchases') });
  const [error, setError] = useState('');
  const [conversions, setConversions] = useState<Array<{ name: string; factorToBase: string }>>([]);
  const [adjustmentItemId, setAdjustmentItemId] = useState('');
  const [purchaseLines, setPurchaseLines] = useState([{ itemId: '', unitId: '', quantity: '', unitCost: '' }]);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>, path: string, body: unknown, change: 'inventory' | 'purchase' | 'supplier'): Promise<boolean> => {
    event.preventDefault();
    const formElement = event.currentTarget;
    setError('');
    setBusy(true);
    try {
      await api(path, { method: 'POST', body: JSON.stringify(body) });
      await refreshBusinessData(client, change);
      formElement.reset();
      return true;
    } catch (submitError) {
      setError(errorText(submitError));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const addItem = (event: FormEvent<HTMLFormElement>) => {
    const form = new FormData(event.currentTarget);
    void submit(event, '/admin/inventory', {
      name: form.get('name'),
      sku: form.get('sku') || null,
      unit: form.get('unit'),
      reorderThreshold: form.get('threshold'),
      conversions,
    }, 'inventory');
    setConversions([]);
  };
  const addSupplier = (event: FormEvent<HTMLFormElement>) => {
    const form = new FormData(event.currentTarget);
    void submit(event, '/admin/suppliers', {
      name: form.get('name'),
      phone: form.get('phone') || null,
    }, 'supplier');
  };
  const adjustStock = (event: FormEvent<HTMLFormElement>) => {
    const form = new FormData(event.currentTarget);
    void submit(event, '/admin/inventory/adjust', {
      inventoryItemId: form.get('itemId'),
      unitId: form.get('unitId') || undefined,
      quantityDelta: form.get('quantityDelta'),
      reason: form.get('reason'),
    }, 'inventory');
  };
  const receivePurchase = async (event: FormEvent<HTMLFormElement>) => {
    const form = new FormData(event.currentTarget);
    const validLines = purchaseLines.filter((line) => line.itemId && line.quantity && line.unitCost);
    if (validLines.length !== purchaseLines.length || validLines.length === 0) {
      setError('Complete every purchase line or remove the empty line.');
      return;
    }
    const saved = await submit(event, '/admin/purchases', {
      supplierId: form.get('supplierId'),
      reference: form.get('reference') || null,
      receivedAt: new Date().toISOString(),
      lines: validLines.map((line) => ({
        inventoryItemId: line.itemId,
        unitId: line.unitId || undefined,
        quantity: line.quantity,
        unitCostMinor: Math.round(Number(line.unitCost) * 100),
      })),
    }, 'purchase');
    if (saved) setPurchaseLines([{ itemId: '', unitId: '', quantity: '', unitCost: '' }]);
  };
  const movements = useQuery({
    queryKey: businessQueryKeys.movements,
    queryFn: () => api<Array<{ id: string; occurredAt: string; source: string; quantityDelta: string; reason: string | null; inventoryItem: { name: string; unit: string }; user: { displayName: string } }>>('/admin/inventory/movements'),
  });
  const items = inventory.data ?? [];
  const activeSuppliers = (suppliers.data ?? []).filter((supplier) => supplier.active);
  const adjustmentItem = items.find((item) => item.id === adjustmentItemId);

  return (
    <div>
      <PageTitle eyebrow="Stock control" title="Inventory" description="Track on-hand quantities, stock movements, purchase costs and reorder thresholds." />
      <ErrorBox message={error || (inventory.isError ? errorText(inventory.error) : '')} />
      <Card className="mt-4 overflow-x-auto p-5">
        <h2 className="font-semibold">On-hand inventory</h2>
        {inventory.isLoading ? <p className="mt-4 text-sm text-cafe-muted">Loading inventory…</p> : items.length ? (
          <table className="mt-4 w-full min-w-[680px] text-left text-sm">
            <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Item</th><th>On hand</th><th>Reorder at</th><th>Avg. cost / base unit</th><th>Status</th></tr></thead>
            <tbody className="divide-y divide-cafe-sand/70">{items.map((item) => {
              const low = Number(item.quantityOnHand) <= Number(item.reorderThreshold);
              return <tr key={item.id}><td className="py-3 font-medium">{item.name}<span className="block text-xs text-cafe-muted">{item.sku ?? 'No SKU'} · base: {item.unit}</span></td>
                <td>{item.quantityOnHand} {item.unit}</td><td>{item.reorderThreshold} {item.unit}</td>
                <td>{item.averageUnitCostMinor === null ? <Badge tone="warning">No cost yet</Badge> : money(Math.round(Number(item.averageUnitCostMinor)))} </td>
                <td><Badge tone={low ? 'warning' : 'success'}>{low ? 'Reorder' : 'In stock'}</Badge></td></tr>;
            })}</tbody>
          </table>
        ) : <div className="mt-4"><EmptyState title="No stock items" detail="Add ingredients or directly stocked products below." /></div>}
      </Card>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card className="p-5">
          <h2 className="mb-4 font-semibold">Add stock item</h2>
          <form className="space-y-3" onSubmit={addItem}>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Item name"><Input name="name" required maxLength={160} /></Field><Field label="SKU"><Input name="sku" maxLength={64} /></Field></div>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Base unit"><Input name="unit" required maxLength={32} placeholder="g, ml, piece" /></Field><Field label="Low-stock threshold (base units)"><Input name="threshold" type="number" min="0" step="0.001" required defaultValue="0" /></Field></div>
            <div>
              <div className="mb-2 flex items-center justify-between"><span className="text-xs font-semibold">Unit conversions (factor to base)</span><Button type="button" size="sm" variant="secondary" onClick={() => setConversions((current) => [...current, { name: '', factorToBase: '' }])}><Plus size={14} /> Add unit</Button></div>
              {conversions.map((conversion, index) => <div className="mb-2 grid grid-cols-[1fr_1fr_auto] gap-2" key={index}>
                <Input placeholder="kg" aria-label="Unit name" value={conversion.name} onChange={(event) => setConversions((current) => current.map((value, i) => i === index ? { ...value, name: event.target.value } : value))} />
                <Input placeholder="1000" aria-label="Factor to base" type="number" min="0.000001" step="0.000001" value={conversion.factorToBase} onChange={(event) => setConversions((current) => current.map((value, i) => i === index ? { ...value, factorToBase: event.target.value } : value))} />
                <Button type="button" size="sm" variant="ghost" onClick={() => setConversions((current) => current.filter((_, i) => i !== index))}><X size={15} /></Button>
              </div>)}
            </div>
            <Button type="submit" disabled={busy}>Create stock item</Button>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="mb-4 font-semibold">Stock adjustment</h2>
          <form className="space-y-3" onSubmit={adjustStock}>
            <Field label="Item"><Select name="itemId" required value={adjustmentItemId} onChange={(event) => setAdjustmentItemId(event.target.value)}><option value="">Select item</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
            <Field label="Unit"><Select name="unitId"><option value="">Choose item base unit ({adjustmentItem?.unit ?? 'unit'})</option>{adjustmentItem?.units.filter((unit) => unit.name !== adjustmentItem.unit).map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</Select></Field>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Quantity change (+/-)"><Input name="quantityDelta" type="number" step="0.001" required placeholder="-2 or 5" /></Field><Field label="Reason"><Input name="reason" required maxLength={500} placeholder="Count correction" /></Field></div>
            <Button type="submit" variant="secondary" disabled={busy}>Record adjustment</Button>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="mb-4 font-semibold">Add supplier</h2>
          <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={addSupplier}>
            <Field label="Supplier name"><Input name="name" required maxLength={160} /></Field>
            <Field label="Phone (optional)"><Input name="phone" maxLength={40} /></Field>
            <Button className="self-end" type="submit" variant="secondary" disabled={busy}>Add supplier</Button>
          </form>
          <div className="mt-4 flex flex-wrap gap-2">{(suppliers.data ?? []).map((supplier) => <Badge key={supplier.id} tone={supplier.active ? 'neutral' : 'warning'}>{supplier.name}{supplier.active ? '' : ' (inactive)'}</Badge>)}</div>
        </Card>

        <Card className="p-5">
          <h2 className="mb-4 font-semibold">Receive purchase</h2>
          <form className="space-y-3" onSubmit={receivePurchase}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Supplier"><Select name="supplierId" required><option value="">Select supplier</option>{activeSuppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</Select></Field>
              <Field label="Reference"><Input name="reference" maxLength={100} placeholder="Invoice / receipt reference" /></Field>
            </div>
            <div className="space-y-3">
              {purchaseLines.map((line, index) => {
                const item = items.find((candidate) => candidate.id === line.itemId);
                return <div className="rounded-xl border border-cafe-sand p-3" key={index}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Stock item"><Select required value={line.itemId} onChange={(event) => setPurchaseLines((current) => current.map((entry, i) => i === index ? { ...entry, itemId: event.target.value, unitId: '' } : entry))}><option value="">Select item</option>{items.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</Select></Field>
                    <Field label="Unit"><Select value={line.unitId} onChange={(event) => setPurchaseLines((current) => current.map((entry, i) => i === index ? { ...entry, unitId: event.target.value } : entry))}><option value="">Base unit ({item?.unit ?? 'unit'})</option>{item?.units.filter((unit) => unit.name !== item.unit).map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</Select></Field>
                    <Field label="Quantity received"><Input type="number" min="0.001" step="0.001" required value={line.quantity} onChange={(event) => setPurchaseLines((current) => current.map((entry, i) => i === index ? { ...entry, quantity: event.target.value } : entry))} /></Field>
                    <Field label="Cost per selected unit (EGP)"><Input type="number" min="0" step="0.01" required value={line.unitCost} onChange={(event) => setPurchaseLines((current) => current.map((entry, i) => i === index ? { ...entry, unitCost: event.target.value } : entry))} /></Field>
                  </div>
                  {purchaseLines.length > 1 && <Button className="mt-2" type="button" size="sm" variant="ghost" onClick={() => setPurchaseLines((current) => current.filter((_, i) => i !== index))}><X size={14} /> Remove line</Button>}
                </div>;
              })}
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => setPurchaseLines((current) => [...current, { itemId: '', unitId: '', quantity: '', unitCost: '' }])}><Plus size={14} /> Add purchase line</Button>
            <p className="text-xs text-cafe-muted">This receipt updates stock and weighted-average cost. Purchases are recorded for inventory costing, not accounts payable.</p>
            <Button type="submit" disabled={busy || activeSuppliers.length === 0 || items.length === 0}>Receive stock</Button>
          </form>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card className="overflow-x-auto p-5">
          <h2 className="font-semibold">Recent movements</h2>
          {movements.isError ? <div className="mt-3"><ErrorBox message={errorText(movements.error)} /></div> : movements.isLoading ? <p className="mt-3 text-sm text-cafe-muted">Loading movements…</p> : movements.data?.length ? (
            <table className="mt-3 w-full min-w-[600px] text-left text-sm">
              <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Date</th><th>Item</th><th>Change</th><th>Reason / type</th><th>By</th></tr></thead>
              <tbody className="divide-y divide-cafe-sand/70">{movements.data.slice(0, 30).map((movement) => <tr key={movement.id}><td className="py-2 whitespace-nowrap">{dateTime(movement.occurredAt)}</td><td>{movement.inventoryItem.name}</td><td>{movement.quantityDelta} {movement.inventoryItem.unit}</td><td>{movement.reason ?? movement.source}</td><td>{movement.user.displayName}</td></tr>)}</tbody>
            </table>
          ) : <p className="mt-3 text-sm text-cafe-muted">No movements recorded yet.</p>}
        </Card>
        <Card className="overflow-x-auto p-5">
          <h2 className="font-semibold">Purchase history</h2>
          {purchases.isError ? <div className="mt-3"><ErrorBox message={errorText(purchases.error)} /></div> : purchases.isLoading ? <p className="mt-3 text-sm text-cafe-muted">Loading purchases…</p> : purchases.data?.length ? (
            <table className="mt-3 w-full min-w-[540px] text-left text-sm">
              <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Received</th><th>Supplier</th><th>Reference</th><th>Items</th></tr></thead>
              <tbody className="divide-y divide-cafe-sand/70">{purchases.data.map((purchase) => <tr key={purchase.id}><td className="py-2 whitespace-nowrap">{dateTime(purchase.receivedAt)}</td><td>{purchase.supplier.name}</td><td>{purchase.reference ?? '—'}</td><td>{purchase.lines.map((line) => `${line.inventoryItem.name}: ${line.quantity} ${line.unitNameSnapshot}`).join(', ')}</td></tr>)}</tbody>
            </table>
          ) : <p className="mt-3 text-sm text-cafe-muted">No purchases recorded yet.</p>}
        </Card>
      </div>
    </div>
  );
}

export function SuppliersPage() {
  const client = useQueryClient();
  const suppliers = useQuery({
    queryKey: businessQueryKeys.suppliers,
    queryFn: () => api<Array<Supplier & { email: string | null; notes: string | null; createdAt: string; _count: { purchases: number } }>>('/admin/suppliers'),
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const addSupplier = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setError('');
    setBusy(true);
    try {
      await api('/admin/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          phone: form.get('phone') || null,
          email: form.get('email') || null,
          notes: form.get('notes') || null,
        }),
      });
      formElement.reset();
      await refreshBusinessData(client, 'supplier');
    } catch (submitError) {
      setError(errorText(submitError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <PageTitle eyebrow="Purchasing" title="Suppliers" description="Keep supplier contact details and purchase history for stock receipts." />
      <ErrorBox message={error || (suppliers.isError ? errorText(suppliers.error) : '')} />
      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="overflow-x-auto p-5">
          <h2 className="font-semibold">Supplier records</h2>
          {suppliers.isLoading ? <p className="mt-4 text-sm text-cafe-muted">Loading suppliers…</p> : suppliers.data?.length ? (
            <table className="mt-4 w-full min-w-[600px] text-left text-sm">
              <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Supplier</th><th>Contact</th><th>Purchases</th><th>Status</th></tr></thead>
              <tbody className="divide-y divide-cafe-sand/70">{suppliers.data.map((supplier) => <tr key={supplier.id}>
                <td className="py-3 font-medium">{supplier.name}<span className="block text-xs text-cafe-muted">{supplier.notes ?? ''}</span></td>
                <td>{supplier.phone ?? supplier.email ?? '—'}{supplier.phone && supplier.email && <span className="block text-xs text-cafe-muted">{supplier.email}</span>}</td>
                <td>{supplier._count.purchases}</td>
                <td><Badge tone={supplier.active ? 'success' : 'neutral'}>{supplier.active ? 'Active' : 'Inactive'}</Badge></td>
              </tr>)}</tbody>
            </table>
          ) : <div className="mt-4"><EmptyState title="No suppliers yet" detail="Add supplier records before receiving purchases." /></div>}
        </Card>
        <Card className="p-5">
          <h2 className="mb-4 font-semibold">Add supplier</h2>
          <form className="space-y-3" onSubmit={addSupplier}>
            <Field label="Supplier name"><Input name="name" required maxLength={160} /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Phone"><Input name="phone" maxLength={40} /></Field>
              <Field label="Email"><Input name="email" type="email" maxLength={254} /></Field>
            </div>
            <Field label="Notes"><Input name="notes" maxLength={500} /></Field>
            <Button type="submit" disabled={busy}>Add supplier</Button>
          </form>
        </Card>
      </div>
    </div>
  );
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
        <p className="mt-2 text-sm text-red-800">Reset Business Data permanently removes sales, receipts, returns, purchases, shifts, and stock movements. Existing audit history and offline synchronization tombstones are retained so the reset remains traceable and invalidated events cannot be re-imported. Users, passwords, roles, product catalog, suppliers, inventory configuration, and application settings remain.</p>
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
