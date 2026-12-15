import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, Printer } from 'lucide-react';
import { MAX_TABLES, RECEIPT_WIDTH_DOTS, type AppSettings } from '@christo-cafe/contracts';
import { Button, Card, ErrorMessage, Field, Input, PageTitle, Select } from '../components/ui';
import { renderReceiptRaster, type ReceiptBlock } from '../lib/receipt-raster';
import { api } from '../lib/api';
import { businessQueryKeys, refreshBusinessData } from '../lib/business-query-cache';
import { normalizeDigits } from '../lib/format';

export function SettingsPage() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: businessQueryKeys.settings, queryFn: () => api<AppSettings>('/settings') });
  const [tables, setTables] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (settings.data) setTables(String(settings.data.tableCount));
  }, [settings.data]);
  const value = Number(normalizeDigits(tables).trim());
  const valid = /^\d+$/.test(normalizeDigits(tables).trim()) && value >= 0 && value <= MAX_TABLES;
  const save = useMutation({
    mutationFn: () => api('/admin/settings', { method: 'PATCH', body: JSON.stringify({ tableCount: value }) }),
    onSuccess: async () => {
      setSaved(true);
      await refreshBusinessData(queryClient, 'settings');
    },
  });

  return (
    <div className="max-w-2xl">
      <PageTitle eyebrow="Administration" title="Settings" description="Options used by the point of sale." />
      <Card className="p-5">
        <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold"><Armchair size={18} /> Tables</h2>
        <p className="mb-4 text-sm text-cafe-muted">
          The number of tables in the café. Cashiers pick a table for dine-in orders and can keep a table’s bill open until
          the customer pays. Set 0 to work without table numbers (bills can still be kept open under a customer name).
        </p>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => { event.preventDefault(); if (valid) { setSaved(false); save.mutate(); } }}
        >
          <Field label={`Number of tables (0–${MAX_TABLES})`} error={tables && !valid ? `Enter a whole number from 0 to ${MAX_TABLES}` : undefined}>
            <Input inputMode="numeric" value={tables} onChange={(event) => { setTables(event.target.value); setSaved(false); }} className="w-40" />
          </Field>
          <Button type="submit" disabled={!valid || save.isPending || settings.isLoading}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        </form>
        {saved && <p role="status" className="mt-3 text-sm font-semibold text-emerald-700">Saved. The point of sale now shows {value} tables.</p>}
        {(save.error || settings.error) && (
          <div className="mt-3"><ErrorMessage>{(save.error ?? settings.error) instanceof Error ? (save.error ?? settings.error)!.message : 'Could not save the settings'}</ErrorMessage></div>
        )}
      </Card>
      {settings.data && <ReceiptPrinterCard settings={settings.data} />}
    </div>
  );
}

type InstalledPrinter = { name: string; driverName: string | null; portName: string | null; status: string | null };
const NO_PRINTER = '';

function testBlocks(printerName: string, drawer: boolean): ReceiptBlock[] {
  return [
    { kind: 'title', text: 'CHRISTO CAFE' },
    { kind: 'center', text: drawer ? 'Cash drawer test' : 'Receipt printer test', small: true },
    { kind: 'rule' },
    { kind: 'pair', label: 'Printer', value: printerName },
    { kind: 'pair', label: 'Time', value: new Date().toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) },
    { kind: 'text', text: 'كريستو كافيه — تجربة الطباعة بالعربي', bold: true },
    { kind: 'rule' },
    { kind: 'total', label: 'TOTAL', value: 'EGP 0.00' },
  ];
}

function ReceiptPrinterCard({ settings }: { settings: AppSettings }) {
  const queryClient = useQueryClient();
  const printers = useQuery({ queryKey: ['admin-printers'], queryFn: () => api<InstalledPrinter[]>('/admin/printers'), staleTime: 0 });
  const [printerName, setPrinterName] = useState(settings.receiptPrinterName ?? NO_PRINTER);
  const [paperWidth, setPaperWidth] = useState<AppSettings['receiptPaperWidth']>(settings.receiptPaperWidth);
  const [openDrawer, setOpenDrawer] = useState(settings.openDrawerOnSale);
  const [autoPrint, setAutoPrint] = useState(settings.autoPrintReceipt);
  const [message, setMessage] = useState<string | null>(null);
  const changed = printerName !== (settings.receiptPrinterName ?? NO_PRINTER)
    || paperWidth !== settings.receiptPaperWidth
    || openDrawer !== settings.openDrawerOnSale
    || autoPrint !== settings.autoPrintReceipt;

  const save = useMutation({
    mutationFn: () => api('/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ receiptPrinterName: printerName || null, receiptPaperWidth: paperWidth, openDrawerOnSale: openDrawer, autoPrintReceipt: autoPrint }),
    }),
    onSuccess: async () => {
      setMessage(printerName ? `Saved. Receipts now print straight to ${printerName}.` : 'Saved. Receipts use the Windows print window.');
      await refreshBusinessData(queryClient, 'settings');
    },
  });
  const test = useMutation({
    mutationFn: (drawer: boolean) => {
      const image = renderReceiptRaster(testBlocks(printerName, drawer), RECEIPT_WIDTH_DOTS[paperWidth], false);
      return api<{ drawerOpened: boolean }>('/admin/print/test', {
        method: 'POST',
        body: JSON.stringify({ printerName, openDrawer: drawer, ...image }),
      });
    },
    onSuccess: (result) => setMessage(result.drawerOpened
      ? 'Test page sent and the cash drawer was told to open.'
      : 'Test page sent. Check that it printed in full and the paper was cut.'),
  });
  const knownPrinter = !printerName || printers.data?.some((printer) => printer.name === printerName);
  const error = save.error ?? test.error ?? printers.error;

  return (
    <Card className="mt-5 p-5">
      <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold"><Printer size={18} /> Receipt printer</h2>
      <p className="mb-4 text-sm text-cafe-muted">
        Choose the thermal receipt printer (for example the Xprinter) to print receipts directly, without the Windows print
        window. With automatic printing on, the receipt prints as soon as the cashier completes a sale; if it cannot
        print, the receipt window opens with the reason. The cash drawer connected to the printer opens once per new
        sale (never for reprints). The printer must be installed in Windows first.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Printer">
          <Select aria-label="Receipt printer" value={printerName} onChange={(event) => { setPrinterName(event.target.value); setMessage(null); }}>
            <option value={NO_PRINTER}>None — use the Windows print window</option>
            {!knownPrinter && <option value={printerName}>{printerName} (not found now)</option>}
            {printers.data?.map((printer) => (
              <option key={printer.name} value={printer.name}>
                {printer.name}{printer.portName ? ` · ${printer.portName}` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Paper width">
          <Select aria-label="Receipt paper width" value={paperWidth} onChange={(event) => { setPaperWidth(event.target.value === '58' ? '58' : '80'); setMessage(null); }}>
            <option value="80">80 mm</option>
            <option value="58">58 mm</option>
          </Select>
        </Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={autoPrint} onChange={(event) => { setAutoPrint(event.target.checked); setMessage(null); }} />
        Print the receipt automatically as soon as a sale is completed (no receipt window)
      </label>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={openDrawer} onChange={(event) => { setOpenDrawer(event.target.checked); setMessage(null); }} />
        Open the cash drawer when a new sale’s receipt is printed
      </label>
      {printers.isLoading && <p className="mt-2 text-xs text-cafe-muted">Reading the printers installed in Windows…</p>}
      {printers.data && !printers.data.length && <p className="mt-2 text-xs text-amber-700">No printers are installed in Windows. Install the printer’s driver, then reload this page.</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => { setMessage(null); save.mutate(); }} disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        <Button variant="secondary" onClick={() => { setMessage(null); test.mutate(false); }} disabled={!printerName || test.isPending}>Print test page</Button>
        <Button variant="secondary" onClick={() => { setMessage(null); test.mutate(true); }} disabled={!printerName || test.isPending}>Test cash drawer</Button>
        <Button variant="ghost" onClick={() => void printers.refetch()} disabled={printers.isFetching}>Refresh printer list</Button>
      </div>
      {message && <p role="status" className="mt-3 text-sm font-semibold text-emerald-700">{message}</p>}
      {error && <div className="mt-3"><ErrorMessage>{error instanceof Error ? error.message : 'The printer action failed'}</ErrorMessage></div>}
    </Card>
  );
}
