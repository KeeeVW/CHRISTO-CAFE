import type { ButtonHTMLAttributes, HTMLAttributes, PropsWithChildren, ReactNode } from 'react';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
};

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  ...props
}: ButtonProps) {
  const styles = {
    primary: 'bg-cafe-ink text-white hover:bg-cafe-leaf disabled:bg-cafe-muted',
    secondary: 'border border-cafe-sand bg-white text-cafe-ink hover:bg-cafe-cream disabled:opacity-50',
    ghost: 'text-cafe-muted hover:bg-cafe-cream hover:text-cafe-ink disabled:opacity-50',
    danger: 'bg-red-700 text-white hover:bg-red-800 disabled:opacity-50',
  };
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition disabled:cursor-not-allowed ${
        size === 'sm' ? 'px-3 py-2 text-xs' : 'px-4 py-2.5 text-sm'
      } ${styles[variant]} ${className}`}
      {...props}
    />
  );
}

export function Card({ children, className = '', ...props }: PropsWithChildren<HTMLAttributes<HTMLElement>>) {
  return <section className={`rounded-2xl border border-cafe-sand/80 bg-white shadow-card ${className}`} {...props}>{children}</section>;
}

export function PageTitle({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && <p className="mb-2 text-xs font-bold uppercase tracking-[0.18em] text-cafe-copper">{eyebrow}</p>}
        <h1 className="font-display text-3xl font-semibold tracking-tight text-cafe-ink">{title}</h1>
        {description && <p className="mt-2 max-w-2xl text-sm text-cafe-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Field({
  label,
  error,
  children,
}: PropsWithChildren<{ label: string; error?: string }>) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-semibold text-cafe-ink">{label}</span>
      {children}
      {error && <span className="block text-xs text-red-700">{error}</span>}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-xl border-cafe-sand bg-white px-3.5 py-2.5 text-sm text-cafe-ink shadow-sm placeholder:text-cafe-muted/70 focus:border-cafe-leaf focus:ring-cafe-leaf ${props.className ?? ''}`}
    />
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full rounded-xl border-cafe-sand bg-white px-3.5 py-2.5 text-sm text-cafe-ink shadow-sm focus:border-cafe-leaf focus:ring-cafe-leaf ${props.className ?? ''}`}
    />
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: PropsWithChildren<{ tone?: 'neutral' | 'success' | 'warning' | 'danger' }>) {
  const tones = {
    neutral: 'bg-cafe-cream text-cafe-muted',
    success: 'bg-emerald-50 text-emerald-800',
    warning: 'bg-amber-50 text-amber-800',
    danger: 'bg-red-50 text-red-800',
  };
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold ${tones[tone]}`}>{children}</span>;
}

export function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="rounded-xl border border-dashed border-cafe-sand px-6 py-10 text-center">
      <p className="font-semibold text-cafe-ink">{title}</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-cafe-muted">{detail}</p>
    </div>
  );
}

export function ErrorMessage({ children }: PropsWithChildren) {
  return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{children}</div>;
}
