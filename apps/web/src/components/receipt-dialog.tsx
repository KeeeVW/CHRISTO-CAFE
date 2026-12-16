import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Printer, X } from 'lucide-react';
import type { AppSettings } from '@christo-cafe/contracts';
import { api } from '../lib/api';
import { businessQueryKeys } from '../lib/business-query-cache';
import { dateTime, money, numberText } from '../lib/format';
import { getReceiptPrintMode } from '../lib/receipt-print-mode';
import { printReceiptDirect, receiptCashier, receiptNumberLabel } from '../lib/receipt-printing';
import type { SaleRecord } from '../lib/records';
import { Button, ErrorMessage, Field, Select } from './ui';
import { t, tError } from '../lib/i18n';

type ReceiptWidth = '58' | '80';

/** Sales whose receipt was already printed automatically: a sale prints by itself once, never again. */
const autoPrintedSales = new Set<string>();

const RECEIPT_PAGE_STYLE_ID = 'receipt-page-size';
const PX_PER_MM = 96 / 25.4;

/**
 * The width the printer really prints on, in mm: an "80 mm" roll prints 72 mm, a "58 mm" roll 48 mm
 * (the Xprinter driver's paper sizes are "80(72)mm" and "58(48)mm").
 */
const PRINTABLE_WIDTH_MM: Record<ReceiptWidth, number> = { '80': 72, '58': 48 };
const PAGE_MARGIN_MM = 1;

/**
 * Sizes the printed page to the receipt itself: as wide as the printer prints and exactly as long
 * as this order's receipt, so the browser sends one short page to the roll printer.
 */
function fitReceiptPage(width: ReceiptWidth): void {
  const content = document.querySelector<HTMLElement>('#receipt-print .receipt-content');
  const contentMm = content ? Math.ceil(content.getBoundingClientRect().height / PX_PER_MM) : 0;
  const pageWidthMm = PRINTABLE_WIDTH_MM[width];
  // The receipt plus its top and bottom margins and 2 mm for rounding. A page wider than it is long
  // is printed sideways (landscape), so a short receipt is never shorter than the page is wide.
  const pageHeightMm = Math.max(pageWidthMm + 1, contentMm + 2 * PAGE_MARGIN_MM + 2);
  let style = document.getElementById(RECEIPT_PAGE_STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = RECEIPT_PAGE_STYLE_ID;
    document.head.appendChild(style);
  }
  const page = `size: ${pageWidthMm}mm ${pageHeightMm}mm; margin: ${PAGE_MARGIN_MM}mm;`;
  // Without an explicit size the browser uses the printer's default paper, which on a roll
  // printer is metres long: the printer then keeps feeding paper after the receipt.
  style.textContent = `@page { ${page} }\n@page receipt${width} { ${page} }`;
}

function removeReceiptPageSize(): void {
  document.getElementById(RECEIPT_PAGE_STYLE_ID)?.remove();
}

function readReceiptWidth(): ReceiptWidth {
  return window.localStorage.getItem('christo-cafe-receipt-width') === '58' ? '58' : '80';
}

export function ReceiptDialog({
  sale,
  onClose,
  purpose = 'history',
  initialError = null,
  autoPrint = false,
}: {
  sale: SaleRecord;
  onClose: () => void;
  purpose?: 'sale-complete' | 'history';
  /** Shown when the automatic print after a sale failed. */
  initialError?: string | null;
  /** Print once by itself as soon as it opens (a sale that was just completed). */
  autoPrint?: boolean;
}) {
  const [width, setWidth] = useState<ReceiptWidth>(readReceiptWidth);
  const [printing, setPrinting] = useState(false);
  const cashier = receiptCashier(sale);
  const [error, setError] = useState<string | null>(initialError);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const printingRef = useRef(false);
  const printMode = getReceiptPrintMode(window.localStorage);
  const settings = useQuery({
    queryKey: businessQueryKeys.settings,
    queryFn: () => api<AppSettings>('/settings'),
    staleTime: 60_000,
  });
  // Direct printing: an administrator chose the receipt printer in Settings.
  const directPrinter = settings.data?.receiptPrinterName ?? null;
  const [useWindowsDialog, setUseWindowsDialog] = useState(false);
  const direct = Boolean(directPrinter) && !useWindowsDialog;

  function changeWidth(value: string): void {
    if (value !== '58' && value !== '80') return;
    setWidth(value);
    window.localStorage.setItem('christo-cafe-receipt-width', value);
  }

  async function printDirect(): Promise<void> {
    if (printingRef.current || !settings.data) return;
    printingRef.current = true;
    setPrinting(true);
    setError(null);
    setPrintMessage(null);
    try {
      // The cash drawer opens only for a sale that was just completed (never for a reprint).
      await printReceiptDirect(sale, settings.data, purpose === 'sale-complete');
      onClose();
    } catch (cause) {
      setError(cause instanceof Error
        ? t('The receipt was not printed: {message}', { message: tError(cause.message) })
        : t('The receipt was not printed.'));
    } finally {
      printingRef.current = false;
      setPrinting(false);
    }
  }

  function printReceipt(): void {
    if (direct) {
      void printDirect();
      return;
    }
    if (printingRef.current) return;
    printingRef.current = true;
    setPrinting(true);
    setError(null);
    setPrintMessage(null);
    const finishPrinting = () => {
      window.removeEventListener('afterprint', finishPrinting);
      printingRef.current = false;
      setPrinting(false);
    };
    window.addEventListener('afterprint', finishPrinting, { once: true });
    try {
      fitReceiptPage(width);
      window.print();
      setPrintMessage(printMode === 'kiosk'
        ? t('Print request sent to the configured Windows default printer. If no receipt comes out, check the printer and retry; the sale remains saved.')
        : t('The browser print dialog was opened. Select the Xprinter queue; if it does not print, check the printer and retry. The sale remains saved.'));
    } catch (cause) {
      finishPrinting();
      setError(cause instanceof Error
        ? t('The saved receipt could not be sent to the printer: {message}', { message: cause.message })
        : t('The saved receipt could not be sent to the printer.'));
    }
  }

  // The receipt's page size must not linger for other printouts (the shift and sales reports).
  useEffect(() => removeReceiptPageSize, []);

  // A completed sale prints its receipt once by itself; "Print" prints it again on request.
  const settingsReady = settings.isSuccess || settings.isError;
  useEffect(() => {
    if (!autoPrint || !settingsReady || autoPrintedSales.has(sale.id)) return;
    autoPrintedSales.add(sale.id);
    // With a receipt printer chosen in Settings the sale screen already printed it directly.
    if (directPrinter) return;
    printReceipt();
    // printReceipt reads the latest state; this runs once per sale.
  }, [autoPrint, settingsReady, sale.id]);

  const receiptNumber = receiptNumberLabel(sale);
  const receiptClass = `receipt-content receipt-width-${width}`;

  return (
    <div className="receipt-dialog-overlay fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="receipt-title" className="no-print w-full max-w-lg rounded-2xl border border-cafe-sand bg-white p-5 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-emerald-700">
              {t('Sale saved')}
            </div>
            <h2 id="receipt-title" className="mt-1 font-display text-xl font-semibold">
              {purpose === 'sale-complete' ? t('Sale completed') : t('Receipt preview')}
            </h2>
            <p className="mt-1 text-xs text-cafe-muted">
              {purpose === 'sale-complete'
                ? t('The sale is saved in the accounts. Printing uses this receipt and will not create another sale.')
                : t('Reprinting uses this saved sale; it will not create another receipt.')}
            </p>
          </div>
          <button type="button" aria-label={t('Close receipt preview')} onClick={onClose} className="rounded-lg p-2 text-cafe-muted hover:bg-cafe-cream"><X size={18} /></button>
        </div>

        <div className="mb-4 overflow-x-auto rounded-xl border border-cafe-sand bg-cafe-cream/40 p-4">
          <ReceiptContent
            className={`${receiptClass} mx-auto bg-white p-3 font-mono text-xs text-black`}
            sale={sale}
            receiptNumber={receiptNumber}
            cashier={cashier}
          />
        </div>

        {direct ? (
          <p className="mb-4 text-xs text-cafe-muted">
            {purpose === 'sale-complete' && settings.data?.openDrawerOnSale
              ? t('Print sends the receipt straight to {printer} and opens the cash drawer.', { printer: directPrinter ?? '' })
              : t('Print sends the receipt straight to {printer}.', { printer: directPrinter ?? '' })}
          </p>
        ) : (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Field label={t('Receipt paper width')}>
            <Select aria-label={t('Receipt paper width')} value={width} onChange={(event) => changeWidth(event.target.value)}>
              <option value="80">{t('80 mm (default)')}</option>
              <option value="58">58 mm</option>
            </Select>
          </Field>
          <span className="pb-2 text-xs text-cafe-muted">
            {printMode === 'kiosk'
              ? t('Direct printing is enabled for the Windows default printer. Paper width is configured in that printer’s preferences.')
              : t('The print dialog opens. Select the Xprinter queue; the saved receipt width is used for printing and PDF export.')}
          </span>
        </div>
        )}
        {error && <div className="mb-3"><ErrorMessage>{error}</ErrorMessage></div>}
        {printMessage && <p role="status" aria-live="polite" className="mb-3 text-xs text-cafe-muted">{printMessage}</p>}
        {direct && error && (
          <p className="mb-3 text-xs">
            <button type="button" className="font-semibold text-cafe-leaf underline" onClick={() => { setUseWindowsDialog(true); setError(null); }}>
              {t('Use the Windows print window instead')}
            </button>
          </p>
        )}
        <div className="flex justify-end gap-2">
          {purpose === 'sale-complete' ? (
            <>
              <Button variant="secondary" onClick={onClose}>{t('OK')}</Button>
              <Button onClick={printReceipt} disabled={printing}>
                <Printer size={15} /> {printing ? t('Sending…') : t('Print')}
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose}>{t('Close')}</Button>
              <Button onClick={printReceipt} disabled={printing}>
                <Printer size={15} /> {printing ? t('Sending…') : t('Print receipt')}
              </Button>
            </>
          )}
        </div>
      </section>
      {/* Rendered straight into <body> so the printout holds only the receipt, on one page. */}
      {createPortal(
        <div id="receipt-print" className="receipt-print-target" aria-hidden="true">
          <ReceiptContent
            className={`${receiptClass} font-mono text-black`}
            sale={sale}
            receiptNumber={receiptNumber}
            cashier={cashier}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}

function ReceiptContent({
  className,
  sale,
  receiptNumber,
  cashier,
}: {
  className: string;
  sale: SaleRecord;
  receiptNumber: string;
  cashier: { name: string; username: string };
}) {
  return (
    <article className={className}>
      <header className="text-center">
        <div className="text-base font-bold tracking-wide">CHRISTO CAFE</div>
        <div className="mt-0.5 text-[10px]">{t('Customer receipt')}</div>
      </header>
      <div className="my-2 border-t border-dashed border-black" />
      <dl className="space-y-1 text-[10px]">
        <ReceiptDetail label={t('Receipt')} value={receiptNumber} strong />
        <ReceiptDetail label={t('Cashier')} value={`${cashier.name || '—'}${cashier.username ? ` (${cashier.username})` : ''}`} />
        <ReceiptDetail label={t('Date & time')} value={dateTime(sale.occurredAt)} />
        <ReceiptDetail label={t('Order type')} value={sale.orderType === 'TAKEAWAY' ? t('Takeaway') : t('Dine-in')} />
        {sale.tableNumber ? <ReceiptDetail label={t('Table')} value={numberText(sale.tableNumber)} strong /> : null}
        {sale.customerName?.trim() && (
          <div className="break-words font-bold">
            <div>{t('Invoice / Customer Name')}:</div>
            <bdi className="mt-0.5 block ps-1">{sale.customerName.trim()}</bdi>
          </div>
        )}
        <ReceiptDetail
          label={t('Payment Method')}
          value={sale.paymentMethod === 'CASH' ? t('Cash') : sale.paymentMethod === 'INSTAPAY' ? t('InstaPay') : t('Not recorded')}
          strong
        />
      </dl>
      <div className="my-2 border-t border-dashed border-black" />
      <div className="space-y-2">
        {sale.lines.map((line, index) => (
          <div key={`${line.productId}-${line.optionId}-${index}`} className="break-inside-avoid">
            <div className="receipt-item-name break-words font-bold">
              <bdi>{line.productName}{line.optionName ? ` · ${line.optionName}` : ''}</bdi>
            </div>
            <div className="receipt-item-line flex justify-between gap-2">
              <span>{numberText(line.quantity)} × {money(line.unitPriceMinor)}</span>
              <span>{money(line.lineTotalMinor)}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="my-2 border-t border-dashed border-black" />
      <div className="flex justify-between gap-2 text-sm font-bold">
        <span>{t('TOTAL')}</span><span>{money(sale.totalMinor)}</span>
      </div>
      <div className="mt-3 text-center text-[10px]">{t('Thank you for visiting CHRISTO CAFE')}</div>
    </article>
  );
}

function ReceiptDetail({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <dt>{label}</dt>
      <dd className={`text-end ${strong ? 'font-bold' : ''}`}><bdi>{value}</bdi></dd>
    </div>
  );
}
