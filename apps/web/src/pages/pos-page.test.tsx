// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PosPage } from './pos-page';

const mocks = vi.hoisted(() => {
  const user = {
    id: 'cashier-id',
    username: 'cashier',
    displayName: 'Cashier',
    role: 'CASHIER' as const,
  };
  const product = {
    id: 'product-id',
    name: 'Coffee',
    sku: null,
    description: null,
    basePriceMinor: 1250 as number | null,
    category: null,
    options: [],
  };
  const sale = {
    id: 'sale-id',
    userId: user.id,
    shiftId: 'shift-id',
    occurredAt: '2026-11-15T10:00:00.000Z',
    orderType: 'DINE_IN' as const,
    paymentMethod: 'CASH' as const,
    customerName: 'Ahmed',
    receiptNumber: 1,
    totalMinor: 1250,
    lines: [],
  };
  return {
    user,
    product,
    sale,
    activeShift: null as null | {
      id: string;
      shiftName: string;
      openedAt: string;
      closedAt: null;
      openedBy: string;
      shiftNumber: number;
    },
    completeSale: vi.fn(),
    printReceiptDirect: vi.fn(),
    settings: { tableCount: 4, receiptPrinterName: null as string | null, receiptPaperWidth: '80', openDrawerOnSale: true, autoPrintReceipt: true },
    api: vi.fn(),
    refreshShift: vi.fn().mockResolvedValue(undefined),
    onShiftClosed: vi.fn(),
    onShiftStarted: vi.fn(),
  };
});

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useOutletContext: () => ({
    activeShift: mocks.activeShift,
    refreshShift: mocks.refreshShift,
    onShiftClosed: mocks.onShiftClosed,
    onShiftStarted: mocks.onShiftStarted,
  }) };
});

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data: queryKey[0] === 'catalog' ? [mocks.product] : queryKey[0] === 'settings' ? mocks.settings : [],
    isLoading: false,
    error: null,
  }),
  useQueryClient: () => ({}),
}));
vi.mock('../lib/api', () => ({ api: mocks.api }));

vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../lib/business-actions', () => ({
  closeShift: vi.fn(),
  completeSale: mocks.completeSale,
  lineTotalMinor: (line: { unitPriceMinor: number; quantity: number }) => line.unitPriceMinor * line.quantity,
  newSaleAttempt: () => ({ eventId: 'event-id', saleId: 'sale-id', occurredAt: '2026-11-15T10:00:00.000Z' }),
  openShift: vi.fn(),
}));
vi.mock('../lib/business-query-cache', () => ({
  businessQueryKeys: { catalog: ['catalog'], settings: ['settings'], heldOrders: ['held-orders'], shiftSummary: ['shift-summary'], expenses: ['expenses'] },
  refreshBusinessData: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../components/receipt-dialog', () => ({
  ReceiptDialog: ({ initialError }: { initialError?: string | null }) => <div role="dialog" aria-label="Receipt window">{initialError}</div>,
}));
vi.mock('../lib/receipt-printing', () => ({ printReceiptDirect: mocks.printReceiptDirect }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.product.basePriceMinor = 1250;
  mocks.settings.receiptPrinterName = null;
});

async function sellOneCoffee(): Promise<void> {
  mocks.activeShift = {
    id: 'shift-id',
    shiftName: 'Morning Shift',
    openedAt: '2026-11-15T08:00:00.000Z',
    closedAt: null,
    openedBy: mocks.user.id,
    shiftNumber: 1,
  };
  mocks.completeSale.mockResolvedValue(mocks.sale);
  render(<PosPage />);
  fireEvent.click(screen.getByRole('button', { name: /Coffee/ }));
  fireEvent.click(screen.getByRole('radio', { name: 'Cash' }));
  fireEvent.click(screen.getByRole('button', { name: 'Complete sale' }));
  await waitFor(() => expect(mocks.completeSale).toHaveBeenCalledOnce());
}

describe('automatic receipt printing', () => {
  it('shows the receipt window after a sale when no receipt printer is set up', async () => {
    await sellOneCoffee();
    expect(await screen.findByRole('dialog', { name: 'Receipt window' })).toBeTruthy();
    expect(mocks.printReceiptDirect).not.toHaveBeenCalled();
  });

  it('prints straight away and opens the drawer, without the receipt window', async () => {
    mocks.settings.receiptPrinterName = 'XP-80C';
    mocks.printReceiptDirect.mockResolvedValue({ drawerOpened: true });
    await sellOneCoffee();

    await waitFor(() => expect(mocks.printReceiptDirect).toHaveBeenCalledWith(mocks.sale, mocks.settings, true));
    expect(await screen.findByText('Sale saved and receipt #1 printed.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Receipt window' })).toBeNull();
  });

  it('opens the receipt window with the reason when the printer fails', async () => {
    mocks.settings.receiptPrinterName = 'XP-80C';
    mocks.printReceiptDirect.mockRejectedValue(new Error('The receipt printer did not respond.'));
    await sellOneCoffee();

    const dialog = await screen.findByRole('dialog', { name: 'Receipt window' });
    expect(dialog.textContent).toContain('The receipt was not printed: The receipt printer did not respond.');
  });
});

describe('POS payment and invoice fields', () => {
  it.each([
    ['Morning Shift', 'CASH', 'Cash'],
    ['Morning Shift', 'INSTAPAY', 'InstaPay'],
    ['Night Shift', 'CASH', 'Cash'],
    ['Night Shift', 'INSTAPAY', 'InstaPay'],
  ] as const)('completes a %s sale with %s and an optional invoice name', async (shiftName, method, label) => {
    mocks.activeShift = {
      id: 'shift-id',
      shiftName,
      openedAt: '2026-11-15T08:00:00.000Z',
      closedAt: null,
      openedBy: mocks.user.id,
      shiftNumber: shiftName === 'Morning Shift' ? 1 : 2,
    };
    mocks.completeSale.mockResolvedValue(mocks.sale);

    render(<PosPage />);
    fireEvent.click(screen.getByRole('button', { name: /Coffee/ }));

    const completeButton = screen.getByRole('button', { name: 'Complete sale' });
    expect(completeButton.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: label }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Customer name' }), {
      target: { value: 'Ahmed' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Table' }), { target: { value: '3' } });
    expect(completeButton.hasAttribute('disabled')).toBe(false);

    fireEvent.click(completeButton);

    await waitFor(() => expect(mocks.completeSale).toHaveBeenCalledWith(
      mocks.user,
      mocks.activeShift,
      method,
      [expect.objectContaining({ product: expect.objectContaining(mocks.product), quantity: 1 })],
      { customerName: 'Ahmed', orderType: 'DINE_IN', tableNumber: 3, heldOrderId: null },
      expect.objectContaining({ eventId: 'event-id' }),
    ));
  });

  it('keeps a bill open for a table without taking payment', async () => {
    mocks.activeShift = {
      id: 'shift-id',
      shiftName: 'Night Shift',
      openedAt: '2026-11-15T08:00:00.000Z',
      closedAt: null,
      openedBy: mocks.user.id,
      shiftNumber: 2,
    };
    mocks.api.mockResolvedValue({ id: 'bill-id', orderNumber: 1, label: 'Ahmed', tableNumber: 2 });
    render(<PosPage />);
    fireEvent.click(screen.getByRole('button', { name: /Coffee/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep bill open (pay later)' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Keep this bill open' }));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Customer name' }), { target: { value: 'Ahmed' } });
    fireEvent.click(dialog.getByRole('radio', { name: '2' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Save bill' }));

    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/held-orders', expect.objectContaining({ method: 'POST' })));
    const body = JSON.parse(String(mocks.api.mock.calls[0]![1].body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      label: 'Ahmed',
      tableNumber: 2,
      orderType: 'DINE_IN',
      lines: [{ productId: 'product-id', productName: 'Coffee', quantity: '1', unitPriceMinor: 1250 }],
    });
    expect(mocks.completeSale).not.toHaveBeenCalled();
    await screen.findByText(/Bill saved/);
  });

  it('does not allow adding or selling a product without a price', async () => {
    mocks.activeShift = {
      id: 'shift-id',
      shiftName: 'Morning Shift',
      openedAt: '2026-11-15T08:00:00.000Z',
      closedAt: null,
      openedBy: mocks.user.id,
      shiftNumber: 1,
    };
    mocks.product.basePriceMinor = null;
    render(<PosPage />);

    expect(screen.getByText('Price not set')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Coffee/ }).hasAttribute('disabled')).toBe(true);
    expect(mocks.completeSale).not.toHaveBeenCalled();
  });
});
