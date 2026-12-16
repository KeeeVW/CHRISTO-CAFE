// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as renderRaw, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReceiptDialog } from './receipt-dialog';
import type { SaleRecord } from '../lib/records';

// jsdom has no canvas: the printer image itself is covered by receipt-raster.test.ts.
vi.mock('../lib/receipt-raster', () => ({
  renderReceiptRaster: () => ({ widthDots: 576, heightDots: 1, rasterBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }),
}));

type Reply = { status: number; body: unknown };
let printerName: string | null = null;
let printReply: Reply = { status: 200, body: { printed: true, drawerOpened: true } };
const requests: Array<{ url: string; body: unknown }> = [];

function render(element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderRaw(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

beforeEach(() => {
  printerName = null;
  printReply = { status: 200, body: { printed: true, drawerOpened: true } };
  requests.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const reply: Reply = url.endsWith('/settings')
      ? { status: 200, body: { tableCount: 0, receiptPrinterName: printerName, receiptPaperWidth: '80', openDrawerOnSale: true } }
      : printReply;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
  }));
});

const savedSale: SaleRecord = {
  id: 'saved-sale-id',
  userId: 'saved-cashier-id',
  shiftId: 'saved-shift-id',
  shiftNumber: 7,
  receiptNumber: 3,
  occurredAt: '2026-03-01T10:00:00.000Z',
  orderType: 'TAKEAWAY',
  paymentMethod: 'CASH',
  customerName: 'Ahmed',
  totalMinor: 1250,
  lines: [{
    productId: 'product-id',
    productName: 'Coffee',
    optionId: null,
    optionName: null,
    quantity: 1,
    unitPriceMinor: 1250,
    lineTotalMinor: 1250,
  }],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('saved receipt actions', () => {
  it('shows the saved invoice name and payment method on the receipt', () => {
    render(<ReceiptDialog sale={savedSale} onClose={vi.fn()} />);

    expect(screen.getAllByText('Invoice / Customer Name:')).toHaveLength(2);
    expect(screen.getAllByText('Ahmed')).toHaveLength(2);
    expect(screen.getAllByText('Payment Method')).toHaveLength(2);
    expect(screen.getAllByText('Cash')).toHaveLength(2);
  });

  it('prints legacy receipts without a name and handles an unrecorded payment method', () => {
    const legacySale: SaleRecord = { ...savedSale, customerName: undefined, paymentMethod: undefined };
    render(<ReceiptDialog sale={legacySale} onClose={vi.fn()} />);

    expect(screen.queryByText('Invoice / Customer Name:')).toBeNull();
    expect(screen.getAllByText('Not recorded')).toHaveLength(2);
  });

  it('displays InstaPay when that payment method was saved', () => {
    render(<ReceiptDialog sale={{ ...savedSale, paymentMethod: 'INSTAPAY' }} onClose={vi.fn()} />);

    expect(screen.getAllByText('InstaPay')).toHaveLength(2);
  });

  it('offers OK without printing after a completed sale', () => {
    const onClose = vi.fn();
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    render(<ReceiptDialog sale={savedSale} purpose="sale-complete" onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(print).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Receipt #3/)).toHaveLength(2);
  });

  it('prints the already-saved receipt once and disables repeated submissions until afterprint', () => {
    const onClose = vi.fn();
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    render(<ReceiptDialog sale={savedSale} purpose="sale-complete" onClose={onClose} />);

    const printButton = screen.getByRole('button', { name: 'Print' });
    fireEvent.click(printButton);
    fireEvent.click(printButton);

    expect(print).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toContain('sale remains saved');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('prints a just-completed sale by itself exactly once, as a single receipt page', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const sale = { ...savedSale, id: 'auto-print-sale' };
    const first = render(<ReceiptDialog sale={sale} purpose="sale-complete" autoPrint onClose={vi.fn()} />);

    await waitFor(() => expect(print).toHaveBeenCalledOnce());
    expect(document.getElementById('receipt-page-size')?.textContent).toMatch(/@page \{ size: 72mm (7[3-9]|[89]\d|\d{3})mm; margin: 1mm; \}\n@page receipt80 \{ size: 72mm \d+mm; margin: 1mm; \}/);
    // The printable copy lives directly in <body>, outside the app and the dialog overlay.
    expect(document.getElementById('receipt-print')?.parentElement).toBe(document.body);

    // Opening the same sale again never prints it again by itself; only "Print" does.
    first.unmount();
    expect(document.getElementById('receipt-page-size')).toBeNull();
    render(<ReceiptDialog sale={sale} purpose="sale-complete" autoPrint onClose={vi.fn()} />);
    await screen.findByRole('button', { name: 'Print' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(print).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledTimes(2);
  });

  it('does not print by itself through the browser when a receipt printer is chosen in Settings', async () => {
    printerName = 'XP-80C';
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    render(<ReceiptDialog sale={{ ...savedSale, id: 'direct-sale' }} purpose="sale-complete" autoPrint onClose={vi.fn()} />);

    await screen.findByText('Print sends the receipt straight to XP-80C and opens the cash drawer.');
    expect(print).not.toHaveBeenCalled();
    expect(requests.some((request) => request.url.endsWith('/print/receipt'))).toBe(false);
  });

  it('prints straight to the chosen receipt printer, opens the drawer for a new sale and closes', async () => {
    printerName = 'XP-80C';
    const onClose = vi.fn();
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    render(<ReceiptDialog sale={savedSale} purpose="sale-complete" onClose={onClose} />);

    await screen.findByText('Print sends the receipt straight to XP-80C and opens the cash drawer.');
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(print).not.toHaveBeenCalled();
    const printRequest = requests.find((request) => request.url.endsWith('/print/receipt'));
    expect(printRequest?.body).toMatchObject({ saleId: 'saved-sale-id', openDrawer: true, widthDots: 576, heightDots: 1 });
  });

  it('never asks for the drawer when reprinting from history', async () => {
    printerName = 'XP-80C';
    const onClose = vi.fn();
    render(<ReceiptDialog sale={savedSale} onClose={onClose} />);

    await screen.findByText('Print sends the receipt straight to XP-80C.');
    fireEvent.click(screen.getByRole('button', { name: 'Print receipt' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(requests.find((request) => request.url.endsWith('/print/receipt'))?.body).toMatchObject({ openDrawer: false });
  });

  it('keeps the receipt open with the reason and a fallback when the printer fails', async () => {
    printerName = 'XP-80C';
    printReply = { status: 503, body: { statusCode: 503, message: 'The receipt printer did not respond. Check that it is turned on, has paper and is connected.' } };
    const onClose = vi.fn();
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    render(<ReceiptDialog sale={savedSale} purpose="sale-complete" onClose={onClose} />);

    await screen.findByText(/straight to XP-80C/);
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));

    expect(await screen.findByText(/The receipt printer did not respond/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use the Windows print window instead' }));
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledOnce();
  });
});
