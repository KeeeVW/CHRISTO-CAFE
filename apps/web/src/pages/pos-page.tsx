import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Coffee, Minus, Plus, Search, ShoppingBag, Trash2, WifiOff } from 'lucide-react';
import { useAuth } from '../auth/auth-context';
import { Button, Card, ConfirmDialog, EmptyState, ErrorMessage, Input, Modal, PageTitle } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { isServerReachable, useServerReachable } from '../lib/connectivity';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { closeShift, completeSale, lineTotalMinor, openShift, type CartLine } from '../lib/business-actions';
import { money, numberText } from '../lib/format';
import { t, tError } from '../lib/i18n';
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
  const [confirmClose, setConfirmClose] = useState(false);
  const [cartElement, setCartElement] = useState<HTMLDivElement | null>(null);
  const saleSubmissionRef = useRef(false);
  const cartMaxHeight = useViewportFitHeight(cartElement);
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
      setError(t('A price for {name} has not been set yet.', { name: product.name }));
      return;
    }
    const priceMinor = product.basePriceMinor + (option?.priceAdjustmentMinor ?? 0);
    if (priceMinor < 0) {
      setError(t('This option would result in a negative price. Ask an administrator to correct it.'));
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
      setError(t('This shift is not available in local storage. Reconnect before closing it.'));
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

  const itemCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const changeQuantity = (line: CartLine, delta: number) => setCart((items) => items.flatMap((item) => {
    if (item !== line) return [item];
    const quantity = item.quantity + delta;
    return quantity <= 0 ? [] : [{ ...item, quantity }];
  }));

  return (
    <div>
      <PageTitle
        eyebrow={t('Point of Sale')}
        title={t('Make a sale')}
        description={t('Choose products and payment method, then save and print a receipt.')}
        actions={
          activeShift && ownsShift ? (
            <Button variant="secondary" size="sm" onClick={() => setConfirmClose(true)}>
              {t('Close shift')}
            </Button>
          ) : null
        }
      />
      {!ownsShift && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-4 p-4">
          <div>
            <div className="font-semibold">{shiftBusy ? t('Another cashier’s shift is active') : t('Open a shift to begin')}</div>
            <div className="mt-1 text-xs text-cafe-muted">
              {shiftBusy
                ? t('Only one cashier shift can be active on this terminal at a time.')
                : t('Record opening cash, then opening and closing times are saved automatically.')}
            </div>
          </div>
          {!shiftBusy && user?.role === 'CASHIER' && <Button onClick={() => setConfirmShiftStart(true)}>{t('Open my shift')}</Button>}
        </Card>
      )}
      {catalog.isLoading && <p className="py-12 text-center text-sm text-cafe-muted">{t('Loading the product catalog…')}</p>}
      {catalog.error && <ErrorMessage>{tError(catalog.error instanceof Error ? catalog.error.message : 'Could not load products')}</ErrorMessage>}
      {error && <div className="mb-4"><ErrorMessage>{tError(error)}</ErrorMessage></div>}
      {!catalog.isLoading && !products.length && (
        <EmptyState title={t('No products yet')} detail={t('An administrator needs to add products before the cashier can create sales.')} />
      )}
      {products.length > 0 && (
        <div className="pos-layout grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_400px]">
          <section className="min-w-0">
            <div className="mb-3 flex flex-wrap gap-3">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-cafe-muted" size={16} />
                <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('Search products')} aria-label={t('Search products')} className="ps-9" />
              </div>
            </div>
            {categories.length > 0 && (
              <div className="scrollbar-thin mb-4 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label={t('Categories')}>
                {['all', ...categories].map((item) => (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    aria-selected={category === item}
                    onClick={() => setCategory(item)}
                    className={`whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold ${
                      category === item ? 'bg-cafe-ink text-white' : 'bg-white text-cafe-muted hover:bg-cafe-sand/60'
                    }`}
                  >
                    {item === 'all' ? t('Everything') : <bdi>{item}</bdi>}
                  </button>
                ))}
              </div>
            )}
            {filtered.length ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-4">
                {filtered.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => selectProduct(product)}
                    disabled={!ownsShift || product.basePriceMinor === null}
                    className="group flex min-h-[132px] flex-col rounded-2xl border border-cafe-sand bg-white p-3.5 text-start shadow-sm transition hover:-translate-y-0.5 hover:border-cafe-leaf/50 hover:shadow-card disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl bg-cafe-cream text-cafe-leaf transition group-hover:bg-cafe-ink group-hover:text-white">
                      <Coffee size={17} />
                    </div>
                    <bdi className="line-clamp-2 block font-semibold leading-snug text-cafe-ink">{product.name}</bdi>
                    {product.category && <bdi className="mt-0.5 block text-[11px] text-cafe-muted">{product.category.name}</bdi>}
                    <div className="mt-auto flex items-end justify-between gap-2 pt-3">
                      <span className="font-display text-base font-semibold">
                        {product.basePriceMinor === null ? t('Price not set') : money(product.basePriceMinor)}
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wide text-cafe-leaf">
                        {product.basePriceMinor === null
                          ? t('Price needed')
                          : product.options.length ? t('Options') : t('Add')}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <EmptyState title={t('No matching products')} detail={t('Try a different search or category.')} />
            )}
          </section>

          {/* Cart: fixed width, its own scroll area, checkout pinned to the bottom. */}
          <div ref={setCartElement} className="lg:sticky lg:top-4 lg:self-start">
          <Card className="pos-cart flex max-h-[calc(100dvh-7rem)] min-h-[480px] flex-col overflow-hidden lg:min-h-[360px]" style={cartMaxHeight ? { maxHeight: cartMaxHeight } : undefined} aria-label={t('Current order')}>
            <div className="shrink-0 border-b border-cafe-sand px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cafe-copper">{t('Current order')}</p>
                  <h2 className="font-display text-lg font-semibold">{t('New sale')}</h2>
                </div>
                <div className="flex items-center gap-2">
                  {cart.length > 0 && (
                    <button type="button" className="rounded-lg px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50" onClick={() => setCart([])}>
                      {t('Clear')}
                    </button>
                  )}
                  <span className="grid h-9 min-w-9 place-items-center rounded-full bg-cafe-cream px-2 text-xs font-bold text-cafe-leaf" aria-label={t('Items')}>{numberText(itemCount)}</span>
                </div>
              </div>
              <fieldset className="mt-3">
                <legend className="sr-only">{t('Order type')}</legend>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('Order type')}>
                  {([
                    { value: 'DINE_IN' as const, label: t('Dine-in') },
                    { value: 'TAKEAWAY' as const, label: t('Takeaway') },
                  ]).map((type) => (
                    <label key={type.value} className="cursor-pointer">
                      <input className="peer sr-only" type="radio" name="orderType" value={type.value} checked={orderType === type.value} onChange={() => setOrderType(type.value)} />
                      <span className={`block rounded-xl border px-3 py-2 text-center text-sm font-semibold transition peer-focus-visible:ring-2 peer-focus-visible:ring-cafe-leaf ${
                        orderType === type.value ? 'border-cafe-leaf bg-cafe-leaf text-white shadow-sm' : 'border-cafe-sand bg-white text-cafe-muted hover:bg-cafe-cream'
                      }`}>{type.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>

            <div className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
              {!cart.length ? (
                <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center">
                  <div className="grid h-12 w-12 place-items-center rounded-full bg-cafe-cream text-cafe-muted"><ShoppingBag size={20} /></div>
                  <div className="mt-3 text-sm font-semibold">{t('Your order is empty')}</div>
                  <div className="mt-1 text-xs text-cafe-muted">{t('Select a product to add it here.')}</div>
                </div>
              ) : cart.map((line) => (
                <div key={`${line.product.id}:${line.optionId ?? 'base'}`} className="rounded-xl border border-cafe-sand/80 px-3 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <bdi className="block break-words text-sm font-semibold leading-snug">{line.product.name}</bdi>
                      {line.optionName && <bdi className="block text-[11px] text-cafe-muted">{line.optionName}</bdi>}
                    </div>
                    <button
                      type="button"
                      aria-label={t('Remove {name}', { name: line.product.name })}
                      className="shrink-0 rounded-md p-1 text-cafe-muted hover:bg-red-50 hover:text-red-700"
                      onClick={() => setCart((items) => items.filter((item) => item !== line))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button type="button" className="rounded-lg border border-cafe-sand p-1.5 hover:bg-cafe-cream" aria-label={t('Decrease quantity')} onClick={() => changeQuantity(line, -1)}><Minus size={13} /></button>
                      <span className="w-7 text-center text-sm font-semibold">{numberText(line.quantity)}</span>
                      <button type="button" className="rounded-lg border border-cafe-sand p-1.5 hover:bg-cafe-cream" aria-label={t('Increase quantity')} onClick={() => changeQuantity(line, 1)}><Plus size={13} /></button>
                      <span className="ms-1 text-[11px] text-cafe-muted">× {money(line.unitPriceMinor)}</span>
                    </div>
                    <span className="whitespace-nowrap text-sm font-bold">{money(lineTotalMinor(line))}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="shrink-0 space-y-3 border-t border-cafe-sand bg-cafe-cream/60 px-4 py-3">
              <fieldset>
                <legend className="mb-1.5 text-xs font-semibold text-cafe-ink">{t('Payment method')} <span className="text-red-700">({t('required')})</span></legend>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('Payment method')}>
                  {([
                    { value: 'CASH', label: t('Cash') },
                    { value: 'INSTAPAY', label: t('InstaPay') },
                  ] as const).map((method) => (
                    <label key={method.value} className="cursor-pointer">
                      <input className="peer sr-only" type="radio" name="paymentMethod" value={method.value} checked={paymentMethod === method.value} required onChange={() => setPaymentMethod(method.value)} />
                      <span className={`block rounded-xl border px-3 py-2 text-center text-sm font-semibold transition peer-focus-visible:ring-2 peer-focus-visible:ring-cafe-leaf ${
                        paymentMethod === method.value ? 'border-cafe-leaf bg-cafe-leaf text-white shadow-sm' : 'border-cafe-sand bg-white text-cafe-muted hover:bg-white'
                      }`}>{method.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="block">
                <span className="sr-only">{t('Customer / Table Name')}</span>
                <Input
                  aria-label={t('Customer / Table Name')}
                  dir="auto"
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                  maxLength={120}
                  placeholder={t('Customer / table name (optional)')}
                  autoComplete="off"
                />
              </label>
              <div className="flex items-center justify-between">
                <span className="text-sm text-cafe-muted">{t('Total')} · {numberText(itemCount)} {t('items')}</span>
                <span className="font-display text-2xl font-bold">{money(totalMinor)}</span>
              </div>
              <Button className="w-full py-3 text-base" disabled={!cart.length || !ownsShift || !paymentMethod || busy} onClick={() => void finishSale()}>
                {busy ? t('Saving sale…') : t('Complete sale')}
              </Button>
              {cart.length > 0 && !paymentMethod && <p className="text-center text-[11px] text-amber-800">{t('Choose a payment method to complete the sale.')}</p>}
              <div className="flex items-center justify-center gap-1.5 text-[10px] text-cafe-muted">
                {!serverReachable && <WifiOff size={12} />}
                {t('Saved on this device first · {count} waiting to be sent', { count: numberText(pendingCount) })}
              </div>
            </div>
          </Card>
          </div>
        </div>
      )}

      {optionProduct && (
        <Modal title={optionProduct.name} description={t('Choose an option or add the standard product.')} onClose={() => setOptionProduct(null)} size="sm"
          footer={<Button variant="ghost" className="w-full" onClick={() => setOptionProduct(null)}>{t('Cancel')}</Button>}>
          <div className="space-y-2">
            <button type="button" onClick={() => addProduct(optionProduct)} className="flex w-full justify-between rounded-xl border border-cafe-sand p-3 text-start text-sm hover:bg-cafe-cream">
              <span>{t('Standard')}</span><span>{optionProduct.basePriceMinor === null ? t('Price not set') : money(optionProduct.basePriceMinor)}</span>
            </button>
            {optionProduct.options.map((option) => (
              <button type="button" key={option.id} onClick={() => addProduct(optionProduct, option.id)} className="flex w-full justify-between rounded-xl border border-cafe-sand p-3 text-start text-sm hover:bg-cafe-cream">
                <bdi>{option.name}</bdi><span>{optionProduct.basePriceMinor === null ? t('Price not set') : money(optionProduct.basePriceMinor + option.priceAdjustmentMinor)}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {confirmClose && (
        <ConfirmDialog
          title={t('Close this shift?')}
          message={t('New sales will need a new shift. The shift report stays available in Shift history.')}
          confirmLabel={t('Close shift')}
          cancelLabel={t('Cancel')}
          onConfirm={() => { setConfirmClose(false); void closeCurrentShift(); }}
          onCancel={() => setConfirmClose(false)}
        />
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

/**
 * On wide screens the cart sits beside the menu and sticks to the top while the menu scrolls.
 * Its height is capped to the space left below its current top edge, so the checkout footer
 * is always on screen — before scrolling (under the page header) and while sticky.
 */
function useViewportFitHeight(element: HTMLElement | null): number | undefined {
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!element) return undefined;
    let frame = 0;
    const measure = () => {
      if (window.innerWidth < 1024) {
        setHeight(undefined);
        return;
      }
      const top = Math.max(element.getBoundingClientRect().top, 16);
      setHeight(Math.max(360, Math.floor(window.innerHeight - top - 16)));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [element]);
  return height;
}
