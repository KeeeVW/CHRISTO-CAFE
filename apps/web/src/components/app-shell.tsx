import { useMemo, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  Boxes,
  Coffee,
  ClipboardList,
  FileBarChart2,
  History,
  LogOut,
  Package,
  ReceiptText,
  ShoppingBasket,
  Users,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/auth-context';
import { api, ApiError } from '../lib/api';
import { isServerReachable, useServerReachable } from '../lib/connectivity';
import { businessQueryKeys } from '../lib/business-query-cache';
import { localDb } from '../lib/offline-db';
import { useSync } from '../sync/sync-context';
import { Badge, Button, ErrorMessage } from './ui';
import { ConfirmShiftLogoutDialog } from './shift-session-dialogs';
import { t, tError } from '../lib/i18n';

type ActiveShift = {
  id: string;
  shiftName: string;
  openedAt: string;
  closedAt: string | null;
  openedBy: string;
  shiftNumber?: number;
};

const navigation = [
  { to: '/', label: 'Overview', icon: Activity, admin: false },
  { to: '/pos', label: 'Point of sale', icon: ShoppingBasket, admin: false },
  { to: '/sales', label: 'Sales history', icon: ReceiptText, admin: false },
  { to: '/shifts', label: 'Shift history', icon: History, admin: false },
  { to: '/expenses', label: 'Expenses', icon: Wallet, admin: true },
  { to: '/reports', label: 'Sales reports', icon: FileBarChart2, admin: true },
  { to: '/products', label: 'Products', icon: Package, admin: true },
  { to: '/inventory', label: 'Inventory', icon: Boxes, admin: true },
  { to: '/suppliers', label: 'Suppliers & purchases', icon: ClipboardList, admin: true },
  { to: '/users', label: 'User management', icon: Users, admin: true },
];

export function AppShell() {
  const { user, offline, logout } = useAuth();
  const { pendingCount, syncing, syncMessage, flush } = useSync();
  const navigate = useNavigate();
  const online = useServerReachable();
  const [shiftLogoutRequired, setShiftLogoutRequired] = useState(false);
  const [logoutReminder, setLogoutReminder] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const allowedNavigation = useMemo(
    () => navigation.filter((item) => !item.admin || user?.role === 'ADMIN'),
    [user?.role],
  );

  const shiftQuery = useQuery({
    queryKey: [...businessQueryKeys.currentShift, user?.id],
    queryFn: async (): Promise<ActiveShift | null> => {
      if (isServerReachable()) {
        try {
          const remote = await api<ActiveShift | null>('/shifts/current');
          if (remote) {
            const local = await localDb.shifts.get(remote.id);
            if (local?.closedAt && local.syncState !== 'SYNCED') return null;
            return remote;
          }
        } catch (error) {
          if (error instanceof ApiError && error.status !== 0 && error.status !== 404) {
            throw new Error('Could not load the active shift');
          }
        }
      }
      if (!user) return null;
      const local = await localDb.shifts
        .where('userId')
        .equals(user.id)
        .filter((shift) => shift.closedAt === null)
        .first();
      return local
        ? {
            id: local.id,
            shiftName: local.displayName,
            openedAt: local.openedAt,
            closedAt: local.closedAt,
            openedBy: local.userId,
            shiftNumber: local.shiftNumber,
          }
        : null;
    },
    enabled: Boolean(user),
  });

  async function signOut(): Promise<void> {
    setLogoutBusy(true);
    setLogoutError(null);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (cause) {
      setLogoutError(cause instanceof Error ? cause.message : 'Logout failed. Your session is still active.');
    } finally {
      setLogoutBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-cafe-cream text-cafe-ink">
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-[252px] flex-col border-e border-cafe-sand bg-white lg:flex">
        <div className="flex h-[82px] items-center gap-3 border-b border-cafe-sand px-6">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-cafe-ink text-cafe-cream"><Coffee size={20} /></div>
          <div>
            <div className="font-display text-sm font-bold tracking-[0.12em]">CHRISTO CAFE</div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-cafe-muted">{t('Operations')}</div>
          </div>
        </div>
        <div className="px-4 pt-5">
          <div className="mb-3 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-cafe-muted">{t('Workspace')}</div>
          <nav className="space-y-1">
            {allowedNavigation.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                    isActive ? 'bg-cafe-ink text-white shadow-sm' : 'text-cafe-muted hover:bg-cafe-cream hover:text-cafe-ink'
                  }`
                }
              >
                <Icon size={17} strokeWidth={1.8} />
                {t(label)}
              </NavLink>
            ))}
          </nav>
        </div>
        <div className="mt-auto border-t border-cafe-sand p-4">
          <div className="mb-3 rounded-xl bg-cafe-cream p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">{t('Local server')}</span>
              <Badge tone={online ? 'success' : 'warning'}>{online ? t('Connected') : t('Not responding')}</Badge>
            </div>
            <div className="mt-2 flex items-center gap-2 text-[11px] text-cafe-muted">
              {online ? <Wifi size={13} /> : <WifiOff size={13} />}
              {syncing
                ? t('Synchronizing saved records…')
                : pendingCount === 1 ? t('1 record waiting') : t('{count} records waiting', { count: pendingCount })}
            </div>
            {pendingCount > 0 && online && (
              <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => void flush()}>
                {t('Sync now')}
              </Button>
            )}
            {logoutReminder && (
              <div role="status" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold leading-5 text-amber-900">
                {t('Your shift is closed. Log out before leaving this register or handing it to another cashier.')}
              </div>
            )}
          </div>
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-cafe-leaf/10 text-xs font-bold text-cafe-leaf">
              {user?.displayName.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold">{user?.displayName}</div>
              <div className="text-[10px] text-cafe-muted">{user?.role === 'ADMIN' ? t('Administrator') : t('Cashier')}</div>
            </div>
            <button onClick={() => void signOut()} aria-label={t('Sign out')} className="rounded-lg p-2 text-cafe-muted hover:bg-cafe-cream hover:text-cafe-ink">
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <div className="lg:ps-[252px]">
        <header className="sticky top-0 z-20 flex min-h-[76px] items-center justify-between border-b border-cafe-sand bg-cafe-cream/95 px-5 backdrop-blur lg:px-8">
          <div className="flex items-center gap-3">
            <div className="lg:hidden"><Coffee size={22} /></div>
            <div>
              {shiftQuery.data && (
                <div className="mt-1 flex items-center gap-2 text-sm font-semibold">
                  <span className="h-2 w-2 rounded-full bg-emerald-600" />
                  <bdi>{t(shiftQuery.data.shiftName)}</bdi> · {shiftQuery.data.shiftNumber ? t('Shift #{number}', { number: shiftQuery.data.shiftNumber }) : t('Active shift')}
                  {shiftQuery.data.openedBy !== user?.id && <Badge tone="warning">{t('Another cashier is active')}</Badge>}
                </div>
              )}
              {!shiftQuery.data && <div className="mt-1 text-xs text-cafe-muted">{t('No active shift')}</div>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {offline && <Badge tone="warning">{t('Offline sign-in')}</Badge>}
            <Badge tone={online ? 'success' : 'warning'}>
              {online ? <Wifi size={12} /> : <WifiOff size={12} />}
              {syncing ? t('Syncing') : online ? t('Connected') : t('Server not responding')}
            </Badge>
            <button onClick={() => void signOut()} className="rounded-xl p-2 text-cafe-muted hover:bg-white lg:hidden" aria-label={t('Sign out')}>
              <LogOut size={17} />
            </button>
          </div>
        </header>
        <nav aria-label={t('Workspace')} className="scrollbar-thin flex gap-1 overflow-x-auto border-b border-cafe-sand bg-white px-3 py-2 lg:hidden">
          {allowedNavigation.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ${
                  isActive ? 'bg-cafe-ink text-white' : 'text-cafe-muted hover:bg-cafe-cream'
                }`
              }
            >
              <Icon size={14} />
              {t(label)}
            </NavLink>
          ))}
        </nav>
        {syncMessage && (
          <div className="mx-5 mt-4 flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 lg:mx-8">
            <span>{tError(syncMessage)}</span>
            <button onClick={() => void flush()} className="ms-3 font-bold underline">{t('Retry')}</button>
          </div>
        )}
        {logoutError && !shiftLogoutRequired && (
          <div className="mx-5 mt-4 lg:mx-8"><ErrorMessage>{logoutError}</ErrorMessage></div>
        )}
        <main className="mx-auto max-w-[1600px] px-5 py-7 lg:px-8">
          <Outlet context={{
            activeShift: shiftQuery.data ?? null,
            refreshShift: shiftQuery.refetch,
            pendingCount,
            onShiftClosed: () => {
              setShiftLogoutRequired(true);
              setLogoutReminder(false);
              setLogoutError(null);
            },
            onShiftStarted: () => setLogoutReminder(false),
          }} />
        </main>
        <footer className="px-5 pb-6 text-center text-[10px] tracking-wide text-cafe-muted/80 lg:px-8">
          {t('CHRISTO CAFE · EGP')}
        </footer>
      </div>
      {shiftLogoutRequired && (
        <ConfirmShiftLogoutDialog
          busy={logoutBusy}
          error={logoutError}
          onLogout={() => void signOut()}
          onStay={() => {
            setShiftLogoutRequired(false);
            setLogoutReminder(true);
            setLogoutError(null);
          }}
        />
      )}
    </div>
  );
}
