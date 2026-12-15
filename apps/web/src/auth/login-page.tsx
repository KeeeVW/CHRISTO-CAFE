import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { loginSchema } from '@christo-cafe/contracts';
import { ArrowRight, Clock3, Coffee, WifiOff } from 'lucide-react';
import { z } from 'zod';
import { IDLE_LOGOUT_KEY, useAuth } from './auth-context';
import { useServerReachable } from '../lib/connectivity';
import { Button, ErrorMessage, Field, Input } from '../components/ui';

type LoginValues = z.infer<typeof loginSchema>;

export function LoginPage() {
  const { login } = useAuth();
  const serverReachable = useServerReachable();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [idleSignedOut] = useState(() => {
    try { return window.sessionStorage.getItem(IDLE_LOGOUT_KEY) === '1'; } catch { return false; }
  });
  const form = useForm<LoginValues>({ resolver: zodResolver(loginSchema) });

  async function submit(values: LoginValues): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      await login(values.username, values.password);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen bg-cafe-cream lg:grid-cols-[1fr_1.1fr]">
      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md">
          <div className="mb-10 flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-cafe-ink text-cafe-cream">
              <Coffee size={24} />
            </div>
            <div>
              <div className="font-display text-xl font-bold tracking-wide text-cafe-ink">CHRISTO CAFE</div>
              <div className="text-xs text-cafe-muted">Cafe operations, made clear.</div>
            </div>
          </div>
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-cafe-copper">Welcome back</p>
          <h1 className="font-display text-3xl font-semibold text-cafe-ink">Sign in to your workspace</h1>
          <p lang="ar" dir="rtl" className="mt-1 text-right text-lg font-semibold text-cafe-leaf">سجّل دخولك بحسابك</p>
          <p className="mt-3 text-sm leading-6 text-cafe-muted">
            Use your cashier or administrator account. Everything is saved on this computer; no internet connection is needed.
          </p>
          <form className="mt-8 space-y-5" onSubmit={form.handleSubmit(submit)}>
            <Field label="Username · اسم المستخدم" error={form.formState.errors.username?.message}>
              <Input autoComplete="username" autoFocus {...form.register('username')} />
            </Field>
            <Field label="Password · كلمة السر" error={form.formState.errors.password?.message}>
              <Input type="password" autoComplete="current-password" {...form.register('password')} />
            </Field>
            {idleSignedOut && !error && (
              <div role="status" className="flex items-start gap-2 rounded-xl bg-cafe-cream p-3 text-xs leading-5 text-cafe-ink ring-1 ring-cafe-sand">
                <Clock3 size={16} className="mt-0.5 shrink-0" />
                <span>The administrator account was signed out after 10 minutes without activity. Sign in again to continue.</span>
              </div>
            )}
            {error && <ErrorMessage>{error}</ErrorMessage>}
            {!serverReachable && (
              <div role="status" className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                <WifiOff size={16} className="mt-0.5 shrink-0" />
                <span>
                  The CHRISTO CAFE server on this computer is not responding. Start CHRISTO CAFE with its desktop shortcut, then sign in.
                  <span lang="ar" dir="rtl" className="mt-1 block text-right">السيرفر مش شغال. شغّل CHRISTO CAFE من الأيقونة اللي على سطح المكتب وبعدين سجّل دخول.</span>
                </span>
              </div>
            )}
            <Button type="submit" disabled={busy} className="w-full">
              {busy ? 'Signing in… · جاري الدخول' : 'Sign in · دخول'}
              {!busy && <ArrowRight size={16} />}
            </Button>
          </form>
          <p className="mt-8 text-xs text-cafe-muted">Access is protected by your account permissions.</p>
        </div>
      </section>
      <aside className="relative hidden overflow-hidden bg-cafe-ink p-12 text-cafe-cream lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-28 -top-24 h-96 w-96 rounded-full border border-white/10" />
        <div className="absolute -right-10 -top-6 h-64 w-64 rounded-full border border-white/10" />
        <div className="relative">
          <span className="rounded-full border border-white/20 px-3 py-1 text-[11px] uppercase tracking-[0.18em] text-white/75">Daily service, thoughtfully managed</span>
          <h2 className="mt-8 max-w-lg font-display text-5xl font-medium leading-[1.12]">A calmer way to run the café.</h2>
          <p className="mt-5 max-w-md text-sm leading-7 text-white/65">
            Sales, shifts, inventory and clear daily reporting—together in one practical workspace.
          </p>
        </div>
        <div className="relative flex items-center gap-3 text-xs text-white/55">
          <span className="h-2 w-2 rounded-full bg-cafe-copper" />
          CHRISTO CAFE · Egypt
        </div>
      </aside>
    </main>
  );
}
