// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './auth-context';
import { api, ApiError } from '../lib/api';
import type { SafeUser } from '@christo-cafe/contracts';

vi.mock('../lib/api', () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
}));

const user: SafeUser = {
  id: 'cashier-id',
  username: 'cashier',
  displayName: 'Cashier',
  role: 'CASHIER',
};

const admin: SafeUser = {
  id: 'admin-id',
  username: 'admin',
  displayName: 'Administrator',
  role: 'ADMIN',
};

function AuthProbe() {
  const auth = useAuth();
  const client = useQueryClient();
  return (
    <div>
      <span>{auth.user?.username ?? 'signed out'}</span>
      <button onClick={() => void auth.login('admin', 'password').catch(() => undefined)}>Sign in</button>
      <button onClick={() => void auth.logout().catch(() => undefined)}>Log out</button>
      <button onClick={() => void auth.logout('idle').catch(() => undefined)}>Idle</button>
      <button onClick={() => client.setQueryData(['admin-users'], ['cached'])}>Cache data</button>
    </div>
  );
}

function renderAuth() {
  const client = new QueryClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <AuthProvider><AuthProbe /></AuthProvider>
      </QueryClientProvider>,
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('authenticated logout', () => {
  it('clears the session and user-specific query cache only after server logout succeeds', async () => {
    vi.mocked(api).mockImplementation(async (path, options) => {
      if (path === '/auth/me') return user;
      if (path === '/auth/logout' && options?.method === 'POST') return undefined;
      throw new Error('Unexpected API request');
    });
    const { client } = renderAuth();
    await screen.findByText('cashier');
    fireEvent.click(screen.getByRole('button', { name: 'Cache data' }));
    expect(client.getQueryData(['admin-users'])).toEqual(['cached']);

    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));

    await screen.findByText('signed out');
    await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0));
    expect(api).toHaveBeenCalledWith('/auth/logout', { method: 'POST' });
  });

  it('keeps the authenticated session and cached records when logout fails', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') return user;
      if (path === '/auth/logout') throw new Error('Server unavailable');
      throw new Error('Unexpected API request');
    });
    const { client } = renderAuth();
    await screen.findByText('cashier');
    client.setQueryData(['admin-users'], ['cached']);

    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));

    await waitFor(() => expect(api).toHaveBeenCalledWith('/auth/logout', { method: 'POST' }));
    expect(screen.getByText('cashier')).toBeTruthy();
    expect(client.getQueryData(['admin-users'])).toEqual(['cached']);
  });

  it('clears the authenticated session and offline query cache even when offline or server is unavailable', async () => {
    const online = navigator.onLine;
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') return user;
      if (path === '/auth/logout') throw new ApiError('Offline', 0);
      throw new Error('Unexpected API request');
    });
    const { client } = renderAuth();
    await screen.findByText('cashier');
    client.setQueryData(['sales', 'cashier-id'], ['saved sale']);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));

    await screen.findByText('signed out');
    await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
  });
});

describe('sign-in', () => {
  it('signs in through the server only (no copy of the password is kept in the browser)', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') throw new ApiError('No session', 401);
      if (path === '/auth/login') return { user: admin, expiresAt: '' };
      throw new Error('Unexpected API request');
    });
    renderAuth();

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));

    await screen.findByText('admin');
    expect(api).toHaveBeenCalledWith('/auth/login', expect.objectContaining({ method: 'POST' }));
    expect(JSON.stringify(window.localStorage)).not.toContain('password');
  });

  it('cannot sign in while the server is stopped', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError('Network unavailable', 0));
    renderAuth();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(api).toHaveBeenCalledWith('/auth/login', expect.anything()));
    expect(screen.getByText('signed out')).toBeTruthy();
  });

  it('remembers that an administrator was signed out for inactivity', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') return admin;
      if (path === '/auth/logout') return undefined;
      throw new Error('Unexpected API request');
    });
    renderAuth();
    await screen.findByText('admin');

    fireEvent.click(screen.getByRole('button', { name: 'Idle' }));

    await screen.findByText('signed out');
    expect(window.sessionStorage.getItem('christo-cafe-idle-logout')).toBe('1');
  });
});
