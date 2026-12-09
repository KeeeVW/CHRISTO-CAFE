// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    totalMinor: 1250,
    lines: [],
    syncState: 'PENDING' as const,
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
    flush: vi.fn().mockResolvedValue(undefined),
    localSaleGet: vi.fn().mockResolvedValue(sale),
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
  useQuery: () => ({ data: [mocks.product], isLoading: false, error: null }),
  useQueryClient: () => ({}),
}));

vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../sync/sync-context', () => ({ useSync: () => ({ flush: mocks.flush, pendingCount: 0 }) }));
vi.mock('../lib/business-actions', () => ({
  closeShift: vi.fn(),
  completeSale: mocks.completeSale,
  lineTotalMinor: (line: { unitPriceMinor: number; quantity: number }) => line.unitPriceMinor * line.quantity,
  openShift: vi.fn(),
}));
vi.mock('../lib/business-query-cache', () => ({
  businessQueryKeys: { catalog: ['catalog'] },
  refreshBusinessData: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/offline-db', () => ({
  localDb: {
    sales: { get: mocks.localSaleGet },
    shifts: { get: vi.fn().mockResolvedValue(undefined) },
    offlineUsers: { get: vi.fn().mockResolvedValue(undefined) },
  },
}));
vi.mock('../components/receipt-dialog', () => ({ ReceiptDialog: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.product.basePriceMinor = 1250;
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
    fireEvent.change(screen.getByRole('textbox', { name: 'Customer / Table Name' }), {
      target: { value: 'Ahmed' },
    });
    expect(completeButton.hasAttribute('disabled')).toBe(false);

    fireEvent.click(completeButton);

    await waitFor(() => expect(mocks.completeSale).toHaveBeenCalledWith(
      mocks.user,
      'shift-id',
      method,
      [expect.objectContaining({ product: expect.objectContaining(mocks.product), quantity: 1 })],
      'Ahmed',
      { shiftNumber: mocks.activeShift?.shiftNumber, shiftName },
      'DINE_IN',
    ));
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
