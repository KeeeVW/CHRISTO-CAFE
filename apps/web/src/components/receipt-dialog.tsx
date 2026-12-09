import { useEffect, useRef, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { dateTime, money } from '../lib/format';
import { getReceiptPrintMode } from '../lib/receipt-print-mode';
import { localDb, type LocalSale } from '../lib/offline-db';
import { Button, ErrorMessage, Field, Select } from './ui';

type ReceiptWidth = '58' | '80';

function readReceiptWidth(): ReceiptWidth {
  return window.localStorage.getItem('christo-cafe-receipt-width') === '58' ? '58' : '80';
}

export function ReceiptDialog({
  sale,
  onClose,
  purpose = 'history',
}: {
  sale: LocalSale;
  onClose: () => void;
  purpose?: 'sale-complete' | 'history';
}) {
  const [width, setWidth] = useState<ReceiptWidth>(readReceiptWidth);
  const [printing, setPrinting] = useState(false);
  const [cashier, setCashier] = useState({
    name: sale.cashierName ?? '',
    username: sale.cashierUsername ?? '',
  });
  const [shiftNumber, setShiftNumber] = useState(sale.shiftNumber);
  const [error, setError] = useState<string | null>(null);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const printingRef = useRef(false);
  const printMode = getReceiptPrintMode(window.localStorage);

  useEffect(() => {
    let mounted = true;
    void Promise.all([
      localDb.shifts.get(sale.shiftId),
      localDb.offlineUsers.get(sale.userId),
    ]).then(([shift, user]) => {
      if (!mounted) return;
      setShiftNumber((current) => current ?? shift?.shiftNumber);
      setCashier((current) => ({
        name: current.name || user?.displayName || shift?.displayName || '',
        username: current.username || user?.username || '',
      }));
    }).catch((cause: unknown) => {
      console.warn('Could not load saved receipt details from this device.', cause);
    });
    return () => { mounted = false; };
  }, [sale.id, sale.shiftId, sale.userId]);

  function changeWidth(value: string): void {
    if (value !== '58' && value !== '80') return;
    setWidth(value);
    window.localStorage.setItem('christo-cafe-receipt-width', value);
  }

  function printReceipt(): void {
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
      window.print();
      setPrintMessage(printMode === 'kiosk'
        ? 'Print request sent to the configured Windows default printer. If no receipt comes out, check the printer and retry; the sale remains saved.'
        : 'The browser print dialog was opened. Select the Xprinter queue; if it does not print, check the printer and retry. The sale remains saved.');
    } catch (cause) {
      finishPrinting();
      setError(cause instanceof Error
        ? `The saved receipt could not be sent to the printer: ${cause.message}`
        : 'The saved receipt could not be sent to the printer.');
    }
  }

  const shiftLabel = shiftNumber
    ? `Shift ${shiftNumber}`
    : sale.shiftName ?? 'Shift number pending sync';
  const receiptNumber = sale.receiptNumber === undefined
    ? `${shiftLabel} — Receipt #P${sale.provisionalReceiptNumber ?? 'pending'} (offline provisional)`
    : `${shiftLabel} — Receipt #${sale.receiptNumber}${
        sale.provisionalReceiptNumber !== undefined
        && sale.provisionalReceiptNumber !== sale.receiptNumber
          ? ` (offline provisional #${sale.provisionalReceiptNumber})`
          : ''
      }`;
  const receiptClass = `receipt-content receipt-width-${width}`;

  return (
    <div className="receipt-dialog-overlay fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="receipt-title" className="no-print w-full max-w-lg rounded-2xl border border-cafe-sand bg-white p-5 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-emerald-700">
              {sale.syncState === 'SYNCED' ? 'Sale synchronized' : 'Sale saved on this device'}
            </div>
            <h2 id="receipt-title" className="mt-1 font-display text-xl font-semibold">
              {purpose === 'sale-complete' ? 'Sale completed' : 'Receipt preview'}
            </h2>
            <p className="mt-1 text-xs text-cafe-muted">
              {purpose === 'sale-complete'
                ? 'The sale is saved on this device. Printing uses this receipt and will not create another sale.'
                : 'Reprinting uses this saved sale; it will not create another receipt.'}
            </p>
          </div>
          <button type="button" aria-label="Close receipt preview" onClick={onClose} className="rounded-lg p-2 text-cafe-muted hover:bg-cafe-cream"><X size={18} /></button>
        </div>

        <div className="mb-4 overflow-x-auto rounded-xl border border-cafe-sand bg-cafe-cream/40 p-4">
          <ReceiptContent
            className={`${receiptClass} mx-auto bg-white p-3 font-mono text-xs text-black`}
            sale={sale}
            receiptNumber={receiptNumber}
            cashier={cashier}
          />
        </div>

        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Field label="Receipt paper width">
            <Select aria-label="Receipt paper width" value={width} onChange={(event) => changeWidth(event.target.value)}>
              <option value="80">80 mm (default)</option>
              <option value="58">58 mm</option>
            </Select>
          </Field>
          <span className="pb-2 text-xs text-cafe-muted">
            {printMode === 'kiosk'
              ? 'Direct printing is enabled for the Windows default printer. Paper width is configured in that printer’s preferences.'
              : 'The print dialog opens. Select the Xprinter queue; the saved receipt width is used for printing and PDF export.'}
          </span>
        </div>
        {error && <div className="mb-3"><ErrorMessage>{error}</ErrorMessage></div>}
        {printMessage && <p role="status" aria-live="polite" className="mb-3 text-xs text-cafe-muted">{printMessage}</p>}
        <div className="flex justify-end gap-2">
          {purpose === 'sale-complete' ? (
            <>
              <Button variant="secondary" onClick={onClose}>OK</Button>
              <Button onClick={printReceipt} disabled={printing}>
                <Printer size={15} /> {printing ? 'Sending…' : 'Print'}
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose}>Close</Button>
              <Button onClick={printReceipt} disabled={printing}>
                <Printer size={15} /> {printing ? 'Sending…' : 'Print receipt'}
              </Button>
            </>
          )}
        </div>
      </section>
      <div id="receipt-print" className="receipt-print-target print-only">
        <ReceiptContent
          className={`${receiptClass} font-mono text-black`}
          sale={sale}
          receiptNumber={receiptNumber}
          cashier={cashier}
        />
      </div>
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
  sale: LocalSale;
  receiptNumber: string;
  cashier: { name: string; username: string };
}) {
  return (
    <article className={className}>
      <header className="text-center">
        <div className="text-base font-bold tracking-wide">CHRISTO CAFE</div>
        <div className="mt-0.5 text-[10px]">Customer receipt</div>
      </header>
      <div className="my-2 border-t border-dashed border-black" />
      <dl className="space-y-1 text-[10px]">
        <ReceiptDetail label="Receipt" value={receiptNumber} strong />
        <ReceiptDetail label="Cashier" value={`${cashier.name || '—'}${cashier.username ? ` (${cashier.username})` : ''}`} />
        <ReceiptDetail label="Date & time" value={dateTime(sale.occurredAt)} />
        {sale.customerName?.trim() && (
          <div className="break-words font-bold">
            <div>Invoice / Customer Name:</div>
            <div className="mt-0.5 pl-1">{sale.customerName.trim()}</div>
          </div>
        )}
        <ReceiptDetail
          label="Payment Method"
          value={sale.paymentMethod === 'CASH' ? 'Cash' : sale.paymentMethod === 'INSTAPAY' ? 'InstaPay' : 'Not recorded'}
          strong
        />
      </dl>
      <div className="my-2 border-t border-dashed border-black" />
      <div className="space-y-2">
        {sale.lines.map((line, index) => (
          <div key={`${line.productId}-${line.optionId}-${index}`} className="break-inside-avoid">
            <div className="break-words font-semibold">
              {line.productName}{line.optionName ? ` · ${line.optionName}` : ''}
            </div>
            <div className="flex justify-between gap-2 text-[10px]">
              <span>{line.quantity} × {money(line.unitPriceMinor)}</span>
              <span>{money(line.lineTotalMinor)}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="my-2 border-t border-dashed border-black" />
      <div className="flex justify-between gap-2 text-sm font-bold">
        <span>TOTAL</span><span>{money(sale.totalMinor)}</span>
      </div>
      <div className="mt-3 text-center text-[10px]">Thank you for visiting CHRISTO CAFE</div>
    </article>
  );
}

function ReceiptDetail({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <dt>{label}</dt>
      <dd className={`text-right ${strong ? 'font-bold' : ''}`}>{value}</dd>
    </div>
  );
}
