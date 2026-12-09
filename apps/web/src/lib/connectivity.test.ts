import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, SERVER_UNREACHABLE } from './api';
import {
  checkServerReachable,
  isServerReachable,
  reportServerReachable,
  subscribeServerReachable,
} from './connectivity';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  reportServerReachable();
});

describe('local server reachability', () => {
  it('treats the local server as reachable even when the computer has no network connection', async () => {
    const online = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      const fetchHealth = vi.fn().mockResolvedValue(jsonResponse(200, { status: 'ok', database: 'ok' }));
      await expect(checkServerReachable(fetchHealth)).resolves.toBe(true);
      expect(isServerReachable()).toBe(true);
      expect(fetchHealth).toHaveBeenCalledWith('/api/health', expect.objectContaining({ cache: 'no-store' }));
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
    }
  });

  it('reports the server as unreachable when the health check fails, and notifies subscribers', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeServerReachable(listener);
    await checkServerReachable(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(isServerReachable()).toBe(false);
    expect(listener).toHaveBeenLastCalledWith(false);

    await checkServerReachable(vi.fn().mockResolvedValue(jsonResponse(200, { status: 'ok' })));
    expect(isServerReachable()).toBe(true);
    expect(listener).toHaveBeenLastCalledWith(true);
    unsubscribe();
  });

  it('treats an unavailable database (503) as not ready for business work', async () => {
    await checkServerReachable(vi.fn().mockResolvedValue(jsonResponse(503, { status: 'unavailable' })));
    expect(isServerReachable()).toBe(false);
  });
});

describe('api client', () => {
  it('maps "API not running" from the local web server to the offline status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      jsonResponse(502, { message: 'down' }, { 'x-christo-cafe-proxy': 'api-unreachable' }),
    ));
    const failure = await api('/catalog').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(SERVER_UNREACHABLE);
    expect(isServerReachable()).toBe(false);
  });

  it('keeps ordinary API errors, with their message, and marks the server reachable', async () => {
    reportServerReachable();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      jsonResponse(401, { statusCode: 401, message: 'Username or password is incorrect' }),
    ));
    const failure = await api('/auth/login', { method: 'POST', body: '{}' }).catch((error: unknown) => error);
    expect((failure as ApiError).status).toBe(401);
    expect((failure as ApiError).message).toBe('Username or password is incorrect');
    expect(isServerReachable()).toBe(true);
  });

  it('joins validation message arrays into one readable message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      jsonResponse(400, { message: ['name must not be empty', 'price is required'] }),
    ));
    const failure = await api('/admin/products', { method: 'POST', body: '{}' }).catch((error: unknown) => error);
    expect((failure as ApiError).message).toBe('name must not be empty. price is required');
  });
});
