import { useState } from 'react';
import { Button, ErrorMessage, Field, Input } from './ui';
import { t } from '../lib/i18n';
import { normalizeDigits } from '../lib/format';

export function ConfirmShiftStartDialog({
  displayName,
  username,
  busy,
  onConfirm,
  onCancel,
}: {
  displayName: string;
  username: string;
  busy: boolean;
  onConfirm: (openingCashMinor: number) => void;
  onCancel: () => void;
}) {
  const [openingCash, setOpeningCash] = useState('0');
  const [error, setError] = useState<string | null>(null);

  function confirm(): void {
    const normalized = normalizeDigits(openingCash);
    const amount = Number(normalized);
    if (!/^\d+(?:\.\d{1,2})?$/.test(normalized) || !Number.isFinite(amount) || amount < 0) {
      setError(t('Enter the opening cash as a number of 0 or more.'));
      return;
    }
    onConfirm(Math.round(amount * 100));
  }

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="shift-start-title" className="w-full max-w-lg rounded-2xl border border-cafe-sand bg-white p-6 shadow-xl">
        <h2 id="shift-start-title" className="font-display text-xl font-semibold">{t('Confirm cashier account')}</h2>
        <p className="mt-3 text-sm leading-6 text-cafe-muted">
          {t('Please confirm that you are logged into the correct cashier account before starting your shift. All sales and transactions during this shift will be recorded under this account.')}
        </p>
        <div className="mt-4 rounded-xl bg-cafe-cream p-4">
          <div className="font-semibold">{displayName}</div>
          <div className="mt-1 text-sm text-cafe-muted">@{username}</div>
        </div>
        <div className="mt-4">
          <Field label={t('Opening cash (EGP)')} error={error ?? undefined}>
            <Input
              inputMode="decimal"
              value={openingCash}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                setOpeningCash(event.target.value);
                setError(null);
              }}
              aria-label={t('Opening cash in EGP')}
            />
          </Field>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onCancel}>{t('Cancel')}</Button>
          <Button disabled={busy} onClick={confirm}>
            {busy ? t('Starting…') : t('Yes, Start My Shift')}
          </Button>
        </div>
      </section>
    </div>
  );
}

export function ConfirmShiftLogoutDialog({
  busy,
  error,
  onLogout,
  onStay,
}: {
  busy: boolean;
  error: string | null;
  onLogout: () => void;
  onStay: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="shift-logout-title" className="w-full max-w-lg rounded-2xl border border-cafe-sand bg-white p-6 shadow-xl">
        <h2 id="shift-logout-title" className="font-display text-xl font-semibold">{t('Shift closed')}</h2>
        <p className="mt-3 text-sm leading-6 text-cafe-muted">
          {t('Your shift has been closed successfully. Please make sure you log out of your account before leaving this register, so the next cashier cannot use your account.')}
        </p>
        {error && <div className="mt-4"><ErrorMessage>{error}</ErrorMessage></div>}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onStay}>{t('Stay Logged In')}</Button>
          <Button variant="danger" disabled={busy} onClick={onLogout}>
            {busy ? t('Logging out…') : error ? t('Retry Logout') : t('Logout Now')}
          </Button>
        </div>
      </section>
    </div>
  );
}
