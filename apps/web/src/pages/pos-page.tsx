import { useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Coffee, Minus, Plus, Search, ShoppingBag, Trash2, WifiOff } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Button, Card, EmptyState, ErrorMessage, Input, PageTitle } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { isServerReachable, useServerReachable } from '../lib/connectivity';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { closeShift, completeSale, lineTotalMinor, openShift, type CartLine } from '../lib/business-actions';
import { money } from '../lib/format';
import {
  localDb,
  type CatalogProduct,
  type LocalSale,
} from '../lib/offline-db';
import { useSync } from '../sync/sync-context';
import { ReceiptDialog } from '../components/receipt-dialog';
import { ConfirmShiftStartDialog } from '../components/shift-session-dialogs';

type ShiftView = {
  id: string;
  shiftName: string;
  openedAt: string;
  closedAt: string | null;
  openedBy: string;
  shiftNumber?: number;
};

type OutletData = {
  activeShift: ShiftView | null;
  refreshShift: () => Promise<unknown>;
  onShiftClosed: () => void;
  onShiftStarted: () => void;
};

async function loadCatalog(): Promise<CatalogProduct[]> {
  if (isServerReachable()) {
    try {
      const products = await api<CatalogProduct[]>('/catalog');
      await localDb.catalog.clear();
      await localDb.catalog.bulkPut(products);
      return products;
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) return localDb.catalog.toArray();
      if (!isServerReachable()) return localDb.catalog.toArray();
      throw error;
    }
  }
  return localDb.catalog.toArray();
}

export function PosPage() {
  const serverReachable = useServerReachable();
  const { user } = useAuth();
  const { flush, pendingCount } = useSync();
  const { activeShift, refreshShift, onShiftClosed, onShiftStarted } = useOutletContext<OutletData>();
  const queryClient = useQueryClient();
  const catalog = useQuery({ queryKey: businessQueryKeys.catalog, queryFn: loadCatalog });
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [paymentMethod, setPaymentMethod] = useState<'' | 'CASH' | 'INSTAPAY'>('');
  const [orderType, setOrderType] = useState<'DINE_IN' | 'TAKEAWAY'>('DINE_IN');
  const [customerName, setCustomerName] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [optionProduct, setOptionProduct] = useState<CatalogProduct | null>(null);
  const [lastSale, setLastSale] = useState<LocalSale | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmShiftStart, setConfirmShiftStart] = useState(false);
  const saleSubmissionRef = useRef(false);
  const shiftActionRef = useRef(false);

  const products = catalog.data ?? [];
  const categories = useMemo(
    () => [...new Set(products.map((product) => product.category?.name).filter((name): name is string => Boolean(name)))],
    [products],
  );
  const filtered = products.filter((product) => {
    const matchesSearch = `${product.name} ${product.sku ?? ''}`.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = category === 'all' || product.category?.name === category;
    return matchesSearch && matchesCategory;
  });
  const totalMinor = cart.reduce((sum, line) => sum + lineTotalMinor(line), 0);
  const ownsShift = Boolean(activeShift && activeShift.openedBy === user?.id && !activeShift.closedAt);
  const shiftBusy = Boolean(activeShift && !ownsShift);

  function addProduct(product: CatalogProduct, optionId: string | null = null): void {
    const option = product.options.find((item) => item.id === optionId);
    if (product.basePriceMinor === null) {
      setError(`A price for ${product.name} has not been set yet.`);
      return;
    }
    const priceMinor = product.basePriceMinor + (option?.priceAdjustmentMinor ?? 0);
    if (priceMinor < 0) {
      setError('This option would result in a negative price. Ask an administrator to correct it.');
      return;
    }
    setCart((current) => {
      const existing = current.find((line) => line.product.id === product.id && line.optionId === optionId);
      if (existing) {
        return current.map((line) =>
          line.product.id === product.id && line.optionId === optionId
            ? { ...line, quantity: line.quantity + 1 }
            : line,
        );
      }
      return [...current, {
        product,
        optionId,
        optionName: option?.name ?? null,
        unitPriceMinor: priceMinor,
        quantity: 1,
      }];
    });
    setOptionProduct(null);
  }

  function selectProduct(product: CatalogProduct): void {
    setError(null);
    if (product.options.length) setOptionProduct(product);
    else addProduct(product);
  }

  async function startShift(openingCashMinor: number): Promise<void> {
    if (!user || user.role !== 'CASHIER' || shiftActionRef.current || ownsShift || shiftBusy) return;
    shiftActionRef.current = true;
    setError(null);
    try {
      await openShift(user, openingCashMinor);
      setConfirmShiftStart(false);
      onShiftStarted();
      await refreshBusinessData(queryClient, 'shift');
      await flush();
      await refreshShift();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open the shift');
    } finally {
      shiftActionRef.current = false;
    }
  }

  async function finishSale(): Promise<void> {
    if (!user || !activeShift || !ownsShift || !cart.length || !paymentMethod || saleSubmissionRef.current) return;
    saleSubmissionRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const saved = await completeSale(user, activeShift.id, paymentMethod, cart, customerName, {
        shiftNumber: activeShift.shiftNumber,
        shiftName: activeShift.shiftName,
      }, orderType);
      setLastSale(saved);
      setCart([]);
      setCustomerName('');
      setPaymentMethod('');
      await refreshBusinessData(queryClient, 'sale');
      await flush();
      const refreshedSale = await localDb.sales.get(saved.id);
      if (refreshedSale) setLastSale(refreshedSale);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sale could not be saved');
    } finally {
      saleSubmissionRef.current = false;
      setBusy(false);
    }
  }

  async function closeCurrentShift(): Promise<void> {
    if (!user || !activeShift || !ownsShift || shiftActionRef.current) return;
    shiftActionRef.current = true;
    const localShift = await localDb.shifts.get(activeShift.id);
    if (!localShift) {
      setError('This shift is not available in local storage. Reconnect before closing it.');
      shiftActionRef.current = false;
      return;
    }
    if (!window.confirm('Close this shift? New sales will require a new shift.')) {
      shiftActionRef.current = false;
      return;
    }
    try {
      await closeShift(user, localShift);
      onShiftClosed();
      await refreshBusinessData(queryClient, 'shift');
      await flush();
      await refreshShift();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not close the shift');
    } finally {
      shiftActionRef.current = false;
    }
  }

  return (
    <div>
      <PageTitle
        eyebrow="Point of sale"
        title="Make a sale"
        description="Choose products and payment method, then save and print a receipt."
        actions={
          activeShift && ownsShift ? (
            <Button variant="secondary" size="sm" onClick={() => void closeCurrentShift()}>
              Close shift
            </Button>
          ) : null
        }
      />
      {!ownsShift && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-4 p-4">
          <div>
            <div className="font-semibold">{shiftBusy ? 'Another cashier’s shift is active' : 'Open a shift to begin'}</div>
            <div className="mt-1 text-xs text-cafe-muted">
              {shiftBusy
                ? 'Only one cashier shift can be active on this terminal at a time.'
                : 'Record opening cash, then opening and closing times are saved automatically.'}
            </div>
          </div>
          {!shiftBusy && user?.role === 'CASHIER' && <Button onClick={() => setConfirmShiftStart(true)}>Open my shift</Button>}
        </Card>
      )}
      {catalog.isLoading && <p className="py-12 text-center text-sm text-cafe-muted">Loading the product catalog…</p>}
      {catalog.error && <ErrorMessage>{catalog.error instanceof Error ? catalog.error.message : 'Could not load products'}</ErrorMessage>}
      {error && <div className="mb-4"><ErrorMessage>{error}</ErrorMessage></div>}
      {!catalog.isLoading && !products.length && (
        <EmptyState title="No products yet" detail="An administrator needs to add products before the cashier can create sales." />
      )}
      {products.length > 0 && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
          <section>
            <div className="mb-4 flex flex-wrap gap-3">
              <div className="relative min-w-[220px] flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-cafe-muted" size={16} />
                <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search products" className="pl-9" />
              </div>
              <select className="rounded-xl border-cafe-sand bg-white px-3 text-sm" value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="all">All categories</option>
                {categories.map((name) => <option key={name}>{name}</option>)}
              </select>
            </div>
            {categories.length > 0 && (
              <div className="mb-5 flex gap-2 overflow-x-auto pb-1">
                {['all', ...categories].map((item) => (
                  <button
                    key={item}
                    onClick={() => setCategory(item)}
                    className={`whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold ${
                      category === item ? 'bg-cafe-ink text-white' : 'bg-white text-cafe-muted hover:bg-cafe-sand/60'
                    }`}
                  >
                    {item === 'all' ? 'Everything' : item}
                  </button>
                ))}
              </div>
            )}
            {filtered.length ? (
              <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                {filtered.map((product) => (
                  <button
                    key={product.id}
                    onClick={() => selectProduct(product)}
                    disabled={!ownsShift || product.basePriceMinor === null}
                    className="group rounded-2xl border border-cafe-sand bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-cafe-leaf/50 hover:shadow-card disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <div className="mb-5 flex h-10 w-10 items-center justify-center rounded-xl bg-cafe-cream text-cafe-leaf transition group-hover:bg-cafe-ink group-hover:text-white">
                      <Coffee size={19} />
                    </div>
                    <div className="font-semibold text-cafe-ink">{product.name}</div>
                    {product.category && <div className="mt-1 text-xs text-cafe-muted">{product.category.name}</div>}
                    <div className="mt-4 flex items-end justify-between">
                      <span className="font-display text-lg font-semibold">
                        {product.basePriceMinor === null ? 'Price not set' : money(product.basePriceMinor)}
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wide text-cafe-leaf">
                        {product.basePriceMinor === null
                          ? 'Price needed'
                          : product.options.length ? 'Options' : 'Add'}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <EmptyState title="No matching products" detail="Try a different search or category." />
            )}
          </section>

          <Card className="flex min-h-[570px] flex-col overflow-hidden">
            <div className="border-b border-cafe-sand p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cafe-copper">Current order</p>
                  <h2 className="mt-1 font-display text-xl font-semibold">New sale</h2>
                </div>
                <ShoppingBag className="text-cafe-leaf" size={20} />
              </div>
              <fieldset className="mt-4">
                <legend className="mb-2 text-xs font-semibold text-cafe-ink">Order type</legend>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Order type">
                  {([
                    { value: 'DINE_IN' as const, label: 'Dine-in' },
                    { value: 'TAKEAWAY' as const, label: 'Takeaway' },
                  ]).map((type) => (
                    <label key={type.value} className="cursor-pointer">
                      <input
                        className="peer sr-only"
                        type="radio"
                        name="orderType"
                        value={type.value}
                        checked={orderType === type.value}
                        onChange={() => setOrderType(type.value)}
                      />
                      <span className={`block rounded-xl border px-3 py-2.5 text-center text-sm font-semibold transition peer-focus-visible:ring-2 peer-focus-visible:ring-cafe-leaf ${
                        orderType === type.value
                          ? 'border-cafe-leaf bg-cafe-leaf text-white shadow-sm'
                          : 'border-cafe-sand bg-white text-cafe-muted hover:bg-cafe-cream'
                      }`}>
                        {type.label}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="mt-4">
                <legend className="mb-2 text-xs font-semibold text-cafe-ink">Payment method <span className="text-red-700">(required)</span></legend>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Payment method">
                  {([
                    { value: 'CASH', label: 'Cash' },
                    { value: 'INSTAPAY', label: 'InstaPay' },
                  ] as const).map((method) => (
                    <label key={method.value} className="cursor-pointer">
                      <input
                        className="peer sr-only"
                        type="radio"
                        name="paymentMethod"
                        value={method.value}
                        checked={paymentMethod === method.value}
                        required
                        onChange={() => setPaymentMethod(method.value)}
                      />
                      <span className={`block rounded-xl border px-3 py-2.5 text-center text-sm font-semibold transition peer-focus-visible:ring-2 peer-focus-visible:ring-cafe-leaf ${
                        paymentMethod === method.value
                          ? 'border-cafe-leaf bg-cafe-leaf text-white shadow-sm'
                          : 'border-cafe-sand bg-white text-cafe-muted hover:bg-cafe-cream'
                      }`}>
                        {method.label}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="mt-3 block space-y-1.5">
                <span className="text-xs font-semibold text-cafe-ink">Customer / Table Name <span className="font-normal text-cafe-muted">(optional)</span></span>
                <Input
                  aria-label="Customer / Table Name"
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                  maxLength={120}
                  placeholder="e.g. Ahmed"
                  autoComplete="off"
                />
              </label>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {!cart.length ? (
                <div className="flex h-full min-h-[220px] flex-col items-center justify-center text-center">
                  <div className="grid h-12 w-12 place-items-center rounded-full bg-cafe-cream text-cafe-muted"><ShoppingBag size={20} /></div>
                  <div className="mt-3 text-sm font-semibold">Your order is empty</div>
                  <div className="mt-1 text-xs text-cafe-muted">Select a product to add it here.</div>
                </div>
              ) : cart.map((line) => (
                <div key={`${line.product.id}:${line.optionId ?? 'base'}`} className="rounded-xl border border-cafe-sand/80 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{line.product.name}</div>
                      {line.optionName && <div className="mt-0.5 text-[11px] text-cafe-muted">{line.optionName}</div>}
                      <div className="mt-1 text-xs text-cafe-muted">{money(line.unitPriceMinor)} each</div>
                    </div>
                    <button
                      aria-label={`Remove ${line.product.name}`}
                      className="rounded-md p-1 text-cafe-muted hover:bg-red-50 hover:text-red-700"
                      onClick={() => setCart((items) => items.filter((item) => item !== line))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <button className="rounded-lg border border-cafe-sand p-1.5" aria-label="Decrease quantity" onClick={() => setCart((items) => items.flatMap((item) => item !== line ? [item] : item.quantity <= 1 ? [] : [{ ...item, quantity: item.quantity - 1 }]))}><Minus size={13} /></button>
                      <span className="w-6 text-center text-xs font-semibold">{line.quantity}</span>
                      <button className="rounded-lg border border-cafe-sand p-1.5" aria-label="Increase quantity" onClick={() => setCart((items) => items.map((item) => item === line ? { ...item, quantity: item.quantity + 1 } : item))}><Plus size={13} /></button>
                    </div>
                    <span className="text-sm font-bold">{money(lineTotalMinor(line))}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="border-t border-cafe-sand bg-cafe-cream/60 p-5">
              <div className="flex items-center justify-between text-sm text-cafe-muted">
                <span>Products · {cart.reduce((sum, line) => sum + line.quantity, 0)}</span>
                <span>Final configured prices</span>
              </div>
              <div className="mt-2 flex items-center justify-between">
                <span className="font-display text-lg font-semibold">Total</span>
                <span className="font-display text-2xl font-bold">{money(totalMinor)}</span>
              </div>
              <Button className="mt-4 w-full" disabled={!cart.length || !ownsShift || !paymentMethod || busy} onClick={() => void finishSale()}>
                {busy ? 'Saving sale…' : 'Complete sale'}
              </Button>
              <div className="mt-3 flex items-center justify-center gap-1.5 text-[10px] text-cafe-muted">
                {!serverReachable && <WifiOff size={12} />}
                Sale saved on this device before sync · {pendingCount} waiting to sync
              </div>
            </div>
          </Card>
        </div>
      )}

      {optionProduct && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setOptionProduct(null);
        }}>
          <Card className="w-full max-w-md p-5" role="dialog" aria-modal="true" aria-labelledby="option-title">
            <h2 id="option-title" className="font-display text-xl font-semibold">{optionProduct.name}</h2>
            <p className="mt-1 text-sm text-cafe-muted">Choose an option or add the standard product.</p>
            <div className="mt-5 space-y-2">
              <button onClick={() => addProduct(optionProduct)} className="flex w-full justify-between rounded-xl border border-cafe-sand p-3 text-left text-sm hover:bg-cafe-cream">
                <span>Standard</span><span>{optionProduct.basePriceMinor === null ? 'Price not set' : money(optionProduct.basePriceMinor)}</span>
              </button>
              {optionProduct.options.map((option) => (
                <button key={option.id} onClick={() => addProduct(optionProduct, option.id)} className="flex w-full justify-between rounded-xl border border-cafe-sand p-3 text-left text-sm hover:bg-cafe-cream">
                  <span>{option.name}</span><span>{optionProduct.basePriceMinor === null ? 'Price not set' : money(optionProduct.basePriceMinor + option.priceAdjustmentMinor)}</span>
                </button>
              ))}
            </div>
            <Button variant="ghost" className="mt-4 w-full" onClick={() => setOptionProduct(null)}>Cancel</Button>
          </Card>
        </div>
      )}
      {confirmShiftStart && user?.role === 'CASHIER' && (
        <ConfirmShiftStartDialog
          displayName={user.displayName}
          username={user.username}
          busy={shiftActionRef.current}
          onConfirm={(openingCashMinor) => void startShift(openingCashMinor)}
          onCancel={() => setConfirmShiftStart(false)}
        />
      )}
      {lastSale && <ReceiptDialog sale={lastSale} purpose="sale-complete" onClose={() => setLastSale(null)} />}
    </div>
  );
}
