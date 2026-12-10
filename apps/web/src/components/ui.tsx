import type { ButtonHTMLAttributes, HTMLAttributes, PropsWithChildren, ReactNode } from 'react';
import { t } from '../lib/i18n';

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
}: PropsWithChildren<{ tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'morning' | 'night' | 'info' }>) {
  const tones = {
    neutral: 'bg-cafe-cream text-cafe-muted',
    success: 'bg-emerald-50 text-emerald-800',
    warning: 'bg-amber-50 text-amber-800',
    danger: 'bg-red-50 text-red-800',
    morning: 'bg-amber-100 text-amber-900 ring-1 ring-amber-300',
    night: 'bg-indigo-100 text-indigo-900 ring-1 ring-indigo-300',
    info: 'bg-sky-50 text-sky-800',
  };
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold ${tones[tone]}`}>{children}</span>;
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

// ------------------------------------------------------------------ V2 shared components

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`w-full rounded-xl border-cafe-sand bg-white px-3.5 py-2.5 text-sm text-cafe-ink shadow-sm placeholder:text-cafe-muted/70 focus:border-cafe-leaf focus:ring-cafe-leaf ${props.className ?? ''}`}
    />
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  label,
  className = '',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <svg aria-hidden viewBox="0 0 24 24" className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-cafe-muted" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input
        type="search"
        aria-label={label ?? placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        dir="auto"
        className="w-full rounded-xl border-cafe-sand bg-white py-2.5 pe-3 ps-9 text-sm text-cafe-ink shadow-sm placeholder:text-cafe-muted/70 focus:border-cafe-leaf focus:ring-cafe-leaf"
      />
    </div>
  );
}

export function KpiCard({
  label,
  value,
  detail,
  tone = 'neutral',
  icon,
  change,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: 'neutral' | 'positive' | 'negative' | 'warning';
  icon?: ReactNode;
  change?: { text: string; direction: 'up' | 'down' | 'flat'; good?: boolean } | null;
}) {
  const accent = {
    neutral: 'text-cafe-ink',
    positive: 'text-emerald-700',
    negative: 'text-red-700',
    warning: 'text-amber-700',
  }[tone];
  const changeTone = !change || change.direction === 'flat'
    ? 'bg-cafe-cream text-cafe-muted'
    : (change.good ?? change.direction === 'up') ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800';
  return (
    <Card className="flex min-w-0 flex-col gap-2 p-4">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-semibold text-cafe-muted">{label}</p>
        {icon && <span className="text-cafe-copper">{icon}</span>}
      </div>
      <p className={`truncate text-2xl font-bold tracking-tight ${accent}`}>{value}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-cafe-muted">
        {change && <span className={`rounded-full px-2 py-0.5 font-semibold ${changeTone}`}>{change.direction === 'up' ? '▲' : change.direction === 'down' ? '▼' : '■'} {change.text}</span>}
        {detail}
      </div>
    </Card>
  );
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-xl border border-cafe-sand bg-white p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${value === option.value ? 'bg-cafe-ink text-white' : 'text-cafe-muted hover:bg-cafe-cream hover:text-cafe-ink'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  size = 'md',
}: PropsWithChildren<{
  title: string;
  description?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}>) {
  const width = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size];
  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-end justify-center bg-cafe-ink/40 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className={`flex max-h-[92vh] w-full ${width} flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl`}>
        <div className="flex items-start justify-between gap-4 border-b border-cafe-sand px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-cafe-ink">{title}</h2>
            {description && <div className="mt-1 text-xs text-cafe-muted">{description}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label={t('Close')} className="rounded-lg p-1.5 text-cafe-muted hover:bg-cafe-cream hover:text-cafe-ink">
            <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-cafe-sand bg-cafe-cream/50 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  danger = false,
  busy = false,
  confirmDisabled = false,
  children,
}: PropsWithChildren<{
  title: string;
  message: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
  busy?: boolean;
  /** Disables only the confirm button (e.g. until a required reason is entered). */
  confirmDisabled?: boolean;
}>) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      size="sm"
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>{cancelLabel}</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={busy || confirmDisabled}>{confirmLabel}</Button>
        </>
      )}
    >
      <div className="space-y-3 text-sm text-cafe-ink">{message}{children}</div>
    </Modal>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  labels,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  labels: { previous: string; next: string; summary: string };
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-cafe-sand px-4 py-3 text-xs text-cafe-muted">
      <span>{labels.summary}</span>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>{labels.previous}</Button>
        <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>{labels.next}</Button>
      </div>
    </div>
  );
}

/** Table shell with alternating rows; pass <thead>/<tbody> content. */
export function DataTable({ children, minWidth = 720, className = '' }: PropsWithChildren<{ minWidth?: number; className?: string }>) {
  return (
    <div className={`overflow-x-auto ${className}`}>
      <table className="data-table w-full text-start text-sm" style={{ minWidth }}>
        {children}
      </table>
    </div>
  );
}

export function SectionTitle({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="font-display text-base font-semibold text-cafe-ink">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-cafe-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-cafe-muted">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-cafe-sand border-t-cafe-leaf" />
      {label}
    </div>
  );
}
