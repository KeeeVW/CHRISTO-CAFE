// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReceiptDialog } from './receipt-dialog';
import type { LocalSale } from '../lib/offline-db';

vi.mock('../lib/offline-db', () => ({
  localDb: {
    shifts: { get: vi.fn().mockResolvedValue(undefined) },
    offlineUsers: { get: vi.fn().mockResolvedValue(undefined) },
  },
}));

const savedSale: LocalSale = {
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
  syncState: 'SYNCED',
};

afterEach(() => {
  cleanup();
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
    const legacySale: LocalSale = { ...savedSale, customerName: undefined, paymentMethod: undefined };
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
});
