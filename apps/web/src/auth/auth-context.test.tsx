// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './auth-context';
import { api, ApiError } from '../lib/api';
import { cacheOfflineCredential, verifyOfflineCredential } from '../lib/offline-db';
import type { SafeUser } from '@christo-cafe/contracts';

vi.mock('../lib/api', () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
}));

vi.mock('../lib/offline-db', () => ({
  cacheOfflineCredential: vi.fn(),
  verifyOfflineCredential: vi.fn(),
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
      <span>{auth.offline ? 'offline' : 'online'}</span>
      <button onClick={() => void auth.login('admin', 'password').catch(() => undefined)}>Sign in</button>
      <button onClick={() => void auth.logout().catch(() => undefined)}>Log out</button>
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

describe('offline sign-in', () => {
  it('caches administrator credentials after a successful sign-in', async () => {
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === '/auth/me') throw new ApiError('No session', 401);
      if (path === '/auth/login') return { user: admin, expiresAt: '' };
      throw new Error('Unexpected API request');
    });
    renderAuth();

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));

    await screen.findByText('admin');
    expect(cacheOfflineCredential).toHaveBeenCalledWith(admin, 'password');
  });

  it('allows administrators to sign in without a network connection', async () => {
    const online = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    vi.mocked(api).mockRejectedValue(new ApiError('Network unavailable', 0));
    vi.mocked(verifyOfflineCredential).mockResolvedValue(admin);
    renderAuth();

    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      await screen.findByText('admin');
      expect(screen.getByText('offline')).toBeTruthy();
      expect(verifyOfflineCredential).toHaveBeenCalledWith('admin', 'password');
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
    }
  });
});
