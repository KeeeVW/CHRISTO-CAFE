import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { SafeUser } from '@christo-cafe/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { cacheOfflineCredential, verifyOfflineCredential } from '../lib/offline-db';

type AuthContextValue = {
  user: SafeUser | null;
  offline: boolean;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const LOGOUT_CHANNEL = 'christo-cafe-auth-session';
const LOGOUT_STORAGE_KEY = 'christo-cafe-auth-logout';
const SESSION_STORAGE_KEY = 'christo-cafe-auth-session-user';

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<SafeUser | null>(null);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(() => {
    setUser(null);
    setOffline(false);
    queryClient.clear();
    try {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {}
  }, [queryClient]);

  useEffect(() => {
    const channel = typeof BroadcastChannel === 'undefined'
      ? null
      : new BroadcastChannel(LOGOUT_CHANNEL);
    const onMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === 'LOGOUT') clearSession();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === LOGOUT_STORAGE_KEY && event.newValue) clearSession();
    };
    channel?.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    return () => {
      channel?.removeEventListener('message', onMessage);
      channel?.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [clearSession]);

  useEffect(() => {
    let mounted = true;

    // Restore saved session immediately (for offline support)
    try {
      const saved = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { user: SafeUser; offline: boolean };
        if (parsed?.user) {
          setUser(parsed.user);
          setOffline(Boolean(parsed.offline));
        }
      }
    } catch {}

    api<SafeUser>('/auth/me')
      .then((currentUser) => {
        if (mounted) {
          setUser(currentUser);
          setOffline(false);
          try {
            window.localStorage.setItem(
              SESSION_STORAGE_KEY,
              JSON.stringify({ user: currentUser, offline: false }),
            );
          } catch {}
        }
      })
      .catch((error: unknown) => {
        if (mounted) {
          if (error instanceof ApiError && error.status === 401) {
            clearSession();
          } else if (error instanceof ApiError && error.status !== 0) {
            console.error('Could not restore the saved session', error);
          }
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [clearSession]);

  const login = useCallback(async (username: string, password: string) => {
    try {
      const result = await api<{ user: SafeUser; expiresAt: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      await cacheOfflineCredential(result.user, password);
      setUser(result.user);
      setOffline(false);
      try {
        window.localStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({ user: result.user, offline: false }),
        );
      } catch {}
      return;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 0) throw error;
      const offlineUser = await verifyOfflineCredential(username, password);
      if (!offlineUser) {
        throw new Error(
          'Cannot reach the CHRISTO CAFE server on this computer, and this account has not been saved for offline sign-in yet. Start the application and sign in once while the local server is running. An internet connection is not required.',
        );
      }
      setUser(offlineUser);
      setOffline(true);
      try {
        window.localStorage.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({ user: offlineUser, offline: true }),
        );
      } catch {}
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await api<void>('/auth/logout', { method: 'POST' });
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        // Offline or network unreachable: proceed with local logout
      } else {
        throw error;
      }
    }
    clearSession();
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(LOGOUT_CHANNEL);
      channel.postMessage({ type: 'LOGOUT' });
      channel.close();
    } else {
      try {
        window.localStorage.setItem(LOGOUT_STORAGE_KEY, `${Date.now()}-${Math.random()}`);
      } catch (error) {
        console.warn('The current session ended, but other CHRISTO CAFE tabs could not be notified.', error);
      }
    }
  }, [clearSession]);

  const value = useMemo(
    () => ({ user, offline, loading, login, logout }),
    [user, offline, loading, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
