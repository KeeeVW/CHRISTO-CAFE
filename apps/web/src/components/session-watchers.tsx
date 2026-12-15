import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock3 } from 'lucide-react';
import type { SafeUser } from '@christo-cafe/contracts';
import { api } from '../lib/api';
import { refreshBusinessData, subscribeToBusinessDataChanges } from '../lib/business-query-cache';
import { dismissLegacyFailures, drainLegacyOutbox, type LegacyDrainResult } from '../lib/legacy-outbox';
import { dateTime, numberText } from '../lib/format';
import { t, tError } from '../lib/i18n';
import { Button, Modal } from './ui';

/** Keeps screens in other tabs of this browser current after a change is saved here. */
export function useCrossTabRefresh(): void {
  const queryClient = useQueryClient();
  useEffect(() => subscribeToBusinessDataChanges(queryClient), [queryClient]);
}

// ------------------------------------------------------------------ administrator idle sign-out

export const ADMIN_IDLE_MS = 10 * 60_000;
const IDLE_WARNING_MS = 60_000;
const ACTIVITY_KEY = 'christo-cafe-last-activity';
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

function readLastActivity(): number {
  try {
    const value = Number(window.localStorage.getItem(ACTIVITY_KEY));
    return Number.isFinite(value) && value > 0 ? value : Date.now();
  } catch {
    return Date.now();
  }
}

/**
 * Signs an administrator out after ten minutes without mouse, keyboard or touch activity in any
 * CHRISTO CAFE tab, with a one-minute warning first. Cashier accounts are not affected.
 */
export function AdminIdleLogout({ user, onIdle }: { user: SafeUser; onIdle: () => void }) {
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const firedRef = useRef(false);

  useEffect(() => {
    if (user.role !== 'ADMIN') return undefined;
    firedRef.current = false;
    let lastWrite = 0;
    const touch = () => {
      const now = Date.now();
      if (now - lastWrite < 5_000) return;
      lastWrite = now;
      try { window.localStorage.setItem(ACTIVITY_KEY, String(now)); } catch {}
      setRemainingMs(null);
    };
    lastWrite = 0;
    touch();
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, touch, { passive: true, capture: true });
    const check = () => {
      const idle = Date.now() - readLastActivity();
      if (idle >= ADMIN_IDLE_MS) {
        if (!firedRef.current) {
          firedRef.current = true;
          onIdle();
        }
        return;
      }
      setRemainingMs(idle >= ADMIN_IDLE_MS - IDLE_WARNING_MS ? ADMIN_IDLE_MS - idle : null);
    };
    const interval = window.setInterval(check, 1_000);
    return () => {
      window.clearInterval(interval);
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, touch, { capture: true });
    };
  }, [onIdle, user.id, user.role]);

  if (remainingMs === null) return null;
  return (
    <Modal
      title={t('Still there?')}
      size="sm"
      onClose={() => { try { window.localStorage.setItem(ACTIVITY_KEY, String(Date.now())); } catch {} setRemainingMs(null); }}
      footer={<Button onClick={() => { try { window.localStorage.setItem(ACTIVITY_KEY, String(Date.now())); } catch {} setRemainingMs(null); }}>{t('Stay signed in')}</Button>}
    >
      <p className="text-sm">
        {t('For security, administrator accounts are signed out after 10 minutes without activity. Signing out in {seconds} seconds.', {
          seconds: numberText(Math.max(0, Math.ceil(remainingMs / 1000))),
        })}
      </p>
    </Modal>
  );
}

// ------------------------------------------------------------------ computer clock check

type SystemStatus = { serverTime: string; latestRecordAt: string | null; clockWarning: boolean; clockBehindMinutes: number };

/** Warns when this computer's clock is earlier than the last recorded work (a wrong date or time). */
export function ClockWarningBanner() {
  const status = useQuery({
    queryKey: ['system-status'],
    queryFn: () => api<SystemStatus>('/system/status'),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });
  const browserOffMinutes = status.data ? Math.round((Date.now() - Date.parse(status.data.serverTime)) / 60_000) : 0;
  if (!status.data?.clockWarning && Math.abs(browserOffMinutes) <= 5) return null;
  return (
    <div role="alert" className="mx-5 mt-4 flex items-start gap-3 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 lg:mx-8">
      <Clock3 size={18} className="mt-0.5 shrink-0" />
      <div>
        <div className="font-bold">{t('The computer clock looks wrong')}</div>
        <div className="mt-1 text-xs leading-5">
          {status.data?.clockWarning && status.data.latestRecordAt
            ? t('The last recorded work is at {time}, which is after the current computer time. Sales recorded now would be dated wrongly.', { time: dateTime(status.data.latestRecordAt) })
            : t('This screen and the server disagree on the time by {minutes} minutes.', { minutes: numberText(Math.abs(browserOffMinutes)) })}
          {' '}
          {t('Open Windows Settings → Time & language → Date & time, turn on "Set time automatically" and choose the Cairo time zone.')}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ records left by an older version

/**
 * Earlier versions could keep sales in the browser while the server was stopped. When a cashier
 * signs in, anything such a version left behind for them is sent once and the old storage removed.
 */
export function LegacyRecordsSender({ user }: { user: SafeUser }) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<LegacyDrainResult | null>(null);

  useEffect(() => {
    if (user.role !== 'CASHIER') return;
    let cancelled = false;
    drainLegacyOutbox(user.id)
      .then(async (outcome) => {
        if (cancelled) return;
        if (outcome.sent) await refreshBusinessData(queryClient, ['sale', 'shift']);
        if (outcome.sent || outcome.failed.length) setResult(outcome);
      })
      .catch((error: unknown) => console.warn('Records saved by an older version could not be sent yet.', error));
    return () => { cancelled = true; };
  }, [queryClient, user.id, user.role]);

  if (!result) return null;
  const close = () => {
    if (result.failed.length) void dismissLegacyFailures(user.id);
    setResult(null);
  };
  return (
    <Modal
      title={t('Records from before the update')}
      size="sm"
      onClose={close}
      footer={<Button onClick={close}>{t('OK')}</Button>}
    >
      <div className="space-y-3 text-sm">
        {result.sent > 0 && (
          <p>{t('{count} records that were waiting on this device were saved to the accounts.', { count: numberText(result.sent) })}</p>
        )}
        {result.failed.length > 0 && (
          <>
            <p className="font-semibold text-red-800">{t('These records could not be saved. Tell the administrator:')}</p>
            <ul className="space-y-1 text-xs">
              {result.failed.map((item) => (
                <li key={item.eventId} className="rounded-lg bg-red-50 px-3 py-2 text-red-900">
                  {dateTime(item.occurredAt)} · {item.type === 'SALE' ? t('Sale') : t('Shift')} — {tError(item.message)}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}
