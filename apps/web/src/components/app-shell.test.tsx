// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './app-shell';

const mocks = vi.hoisted(() => ({
  user: { id: 'user-1', displayName: 'Morning', role: 'CASHIER' } as { id: string; displayName: string; role: string },
}));

vi.mock('../lib/api', () => ({ api: vi.fn(async () => null), ApiError: class ApiError extends Error {} }));
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: mocks.user, logout: vi.fn() }) }));
vi.mock('../lib/connectivity', () => ({ useServerReachable: () => true }));
vi.mock('./session-watchers', () => ({
  AdminIdleLogout: () => null,
  ClockWarningBanner: () => null,
  LegacyRecordsSender: () => null,
  useCrossTabRefresh: () => undefined,
}));

function renderShell() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/pos']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="*" element={<div>page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const sideMenu = () => document.getElementById('side-menu')!;

afterEach(() => {
  cleanup();
  mocks.user = { id: 'user-1', displayName: 'Morning', role: 'CASHIER' };
});

describe('side menu', () => {
  it('starts closed for shift accounts and opens and closes from the top bar', () => {
    renderShell();
    const toggle = screen.getByRole('button', { name: 'Open menu' });
    expect(sideMenu().className).toContain('hidden');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(sideMenu().className).not.toContain('hidden');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getAllByRole('button', { name: 'Close menu' })[0]!);
    expect(sideMenu().className).toContain('hidden');
  });

  it('closes after picking a page', () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getAllByRole('link', { name: 'Sales history' })[0]!);
    expect(sideMenu().className).toContain('hidden');
  });

  it('stays a fixed sidebar for administrators', () => {
    mocks.user = { id: 'admin-1', displayName: 'Admin', role: 'ADMIN' };
    renderShell();
    expect(screen.queryByRole('button', { name: 'Open menu' })).toBeNull();
    expect(sideMenu().className).toContain('lg:flex');
  });
});
