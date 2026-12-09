// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProductsPage } from './admin-pages';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

const product = {
  id: 'product-1',
  name: 'Latte',
  sku: 'LATTE',
  categoryId: 'category-1',
  basePriceMinor: 2500,
  directInventoryItemId: null,
  directStockQuantity: '1',
  directInventoryItem: null,
  active: true,
  category: { id: 'category-1', name: 'Coffee' },
  options: [],
  recipe: [],
};

function renderProducts() {
  vi.stubGlobal('BroadcastChannel', undefined);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ProductsPage />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('product editing', () => {
  it('shows products without prices and allows editing them with a blank price', async () => {
    const unpriced = { ...product, basePriceMinor: null };
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/admin/products') return [unpriced];
      if (path === '/admin/categories') return [product.category];
      if (path === '/admin/inventory') return [];
      throw new Error(`Unexpected request ${path}`);
    });
    renderProducts();

    expect(await screen.findAllByText('Price not set')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Menu price (EGP) — optional') as HTMLInputElement).value).toBe('');
  });

  it('prefills current values and cancel closes the editor without a mutation', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/admin/products') return [product];
      if (path === '/admin/categories') return [product.category];
      if (path === '/admin/inventory') return [];
      throw new Error(`Unexpected request ${path}`);
    });
    renderProducts();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));

    expect((screen.getByLabelText('Product name') as HTMLInputElement).value).toBe('Latte');
    expect((screen.getByLabelText('Menu price (EGP) — optional') as HTMLInputElement).value).toBe('25.00');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Add product')).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('rejects invalid selling prices before sending a product update', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/admin/products') return [product];
      if (path === '/admin/categories') return [product.category];
      if (path === '/admin/inventory') return [];
      throw new Error(`Unexpected request ${path}`);
    });
    renderProducts();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Menu price (EGP) — optional'), { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Enter a valid price in EGP or leave it blank');
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('saves edited name and price, then refreshes catalog and product data', async () => {
    vi.mocked(api).mockImplementation(async (path, options) => {
      if (path === '/admin/products' && !options) return [product];
      if (path === '/admin/categories') return [product.category];
      if (path === '/admin/inventory') return [];
      if (path === '/admin/products/product-1' && options?.method === 'PATCH') return {};
      throw new Error(`Unexpected request ${path}`);
    });
    const { client } = renderProducts();
    client.setQueryData(['catalog'], [{ id: 'product-1', name: 'Latte' }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'Cafe Latte' } });
    fireEvent.change(screen.getByLabelText('Menu price (EGP) — optional'), { target: { value: '31.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect((await screen.findByRole('status')).textContent).toContain('Product changes saved.');
    expect(api).toHaveBeenCalledWith('/admin/products/product-1', expect.objectContaining({
      method: 'PATCH',
      body: expect.stringContaining('"name":"Cafe Latte"'),
    }));
    await waitFor(() => expect(client.getQueryState(['catalog'])?.isInvalidated).toBe(true));
  });
});
