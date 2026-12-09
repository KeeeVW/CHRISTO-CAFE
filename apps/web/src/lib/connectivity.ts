import { useSyncExternalStore } from 'react';

/**
 * Tracks whether the CHRISTO CAFE server on this computer is reachable.
 *
 * The application runs entirely on the local computer, so internet access is
 * irrelevant. `navigator.onLine` reports whether any network adapter is connected,
 * and becomes false when Wi-Fi is switched off even though http://localhost still
 * works, which made the app wrongly report itself as offline. Reachability is
 * instead derived from real responses of the local API.
 */

type Listener = (reachable: boolean) => void;

const HEALTH_PATH = '/api/health';
const CHECK_INTERVAL_REACHABLE_MS = 30_000;
const CHECK_INTERVAL_UNREACHABLE_MS = 5_000;
const CHECK_TIMEOUT_MS = 5_000;

let reachable = true;
const listeners = new Set<Listener>();

function setReachable(value: boolean): void {
  if (value === reachable) return;
  reachable = value;
  for (const listener of listeners) listener(value);
}

export function isServerReachable(): boolean {
  return reachable;
}

export function reportServerReachable(): void {
  setReachable(true);
}

export function reportServerUnreachable(): void {
  setReachable(false);
}

export function subscribeServerReachable(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Asks the local API whether it and its database are available. */
export async function checkServerReachable(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS) : null;
  try {
    const response = await fetchImpl(HEALTH_PATH, {
      cache: 'no-store',
      credentials: 'include',
      ...(controller ? { signal: controller.signal } : {}),
    });
    setReachable(response.ok);
  } catch {
    setReachable(false);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return reachable;
}

/** Periodically re-checks the local server; checks sooner while it is unreachable. */
export function startConnectivityMonitor(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const schedule = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(run, reachable ? CHECK_INTERVAL_REACHABLE_MS : CHECK_INTERVAL_UNREACHABLE_MS);
  };
  const run = () => {
    void checkServerReachable().finally(schedule);
  };
  const runNow = () => {
    clearTimeout(timer);
    run();
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') runNow();
  };
  const unsubscribe = subscribeServerReachable(schedule);

  // Network adapter changes do not decide reachability; they only trigger a re-check.
  window.addEventListener('online', runNow);
  window.addEventListener('offline', runNow);
  document.addEventListener('visibilitychange', onVisibility);
  run();

  return () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribe();
    window.removeEventListener('online', runNow);
    window.removeEventListener('offline', runNow);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

export function useServerReachable(): boolean {
  return useSyncExternalStore(subscribeServerReachable, isServerReachable, isServerReachable);
}
