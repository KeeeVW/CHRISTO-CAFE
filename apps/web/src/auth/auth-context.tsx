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

type AuthContextValue = {
  user: SafeUser | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: (reason?: 'idle') => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const LOGOUT_CHANNEL = 'christo-cafe-auth-session';
const LOGOUT_STORAGE_KEY = 'christo-cafe-auth-logout';
const SESSION_STORAGE_KEY = 'christo-cafe-auth-session-user';
/** Set when an administrator was signed out for inactivity; the sign-in page explains it. */
export const IDLE_LOGOUT_KEY = 'christo-cafe-idle-logout';

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<SafeUser | null>(null);
  const [loading, setLoading] = useState(true);

  const clearSession = useCallback(() => {
    setUser(null);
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
    // Show the last account immediately while the server confirms the session.
    try {
      const saved = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { user?: SafeUser };
        if (parsed?.user) setUser(parsed.user);
      }
    } catch {}

    api<SafeUser>('/auth/me')
      .then((currentUser) => {
        if (!mounted) return;
        setUser(currentUser);
        try {
          window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ user: currentUser }));
        } catch {}
      })
      .catch((error: unknown) => {
        if (!mounted) return;
        if (error instanceof ApiError && error.status === 401) clearSession();
        else console.error('Could not restore the saved session', error);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [clearSession]);

  const login = useCallback(async (username: string, password: string) => {
    const result = await api<{ user: SafeUser; expiresAt: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setUser(result.user);
    try {
      window.sessionStorage.removeItem(IDLE_LOGOUT_KEY);
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ user: result.user }));
    } catch {}
  }, []);

  const logout = useCallback(async (reason?: 'idle') => {
    try {
      await api<void>('/auth/logout', { method: 'POST' });
    } catch (error) {
      // An expired session or a stopped server still ends the session on this screen.
      if (!(error instanceof ApiError) || (error.status !== 0 && error.status !== 401)) throw error;
    }
    if (reason === 'idle') {
      try { window.sessionStorage.setItem(IDLE_LOGOUT_KEY, '1'); } catch {}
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
    () => ({ user, loading, login, logout }),
    [user, loading, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
