import {
  cairoBusinessDayBounds,
  cairoCalendarMonth,
  cairoDate,
  cairoMonthBounds,
} from '@christo-cafe/contracts';
import { getLocale } from './i18n';

export const currency = new Intl.NumberFormat('en-EG', {
  style: 'currency',
  currency: 'EGP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const arabicCurrency = new Intl.NumberFormat('ar-EG', {
  style: 'currency',
  currency: 'EGP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** BCP-47 tag for Intl formatting in the current interface language. */
export function intlLocale(): string {
  return getLocale() === 'ar' ? 'ar-EG' : 'en-EG';
}

function cairoDateTimeFormatter() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function parseCairoDate(date: string): [number, number, number] {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) throw new Error('Date must use YYYY-MM-DD format');
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (utcDate.toISOString().slice(0, 10) !== date) {
    throw new Error('Date must be a valid YYYY-MM-DD value');
  }
  return [year, month, day];
}

function cairoDateTimeKey(value: Date): string {
  const parts = Object.fromEntries(cairoDateTimeFormatter().formatToParts(value).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function nextCalendarDate(date: string): string {
  const [year, month, day] = parseCairoDate(date);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const nextParts = Object.fromEntries(cairoDateTimeFormatter().formatToParts(next).map((part) => [part.type, part.value]));
  return `${nextParts.year}-${nextParts.month}-${nextParts.day}`;
}

function cairoDateTimeUtc(date: string, hour: number, minute = 0, second = 0): Date {
  const [year, month, day] = parseCairoDate(date);
  const target = `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  const targetEpoch = Date.UTC(year, month - 1, day, hour, minute, second);
  let before = targetEpoch - 36 * 60 * 60 * 1000;
  let after = targetEpoch + 36 * 60 * 60 * 1000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    const key = cairoDateTimeKey(new Date(middle));
    if (key < target) before = middle;
    else after = middle;
  }
  return new Date(after);
}

export function money(amountMinor: number): string {
  return (getLocale() === 'ar' ? arabicCurrency : currency).format(amountMinor / 100);
}

/** Amount with sign, e.g. "+EGP 12.00" / "−EGP 3.00" (for changes and outgoing money). */
export function signedMoney(amountMinor: number): string {
  if (amountMinor === 0) return money(0);
  return `${amountMinor > 0 ? '+' : '−'}${money(Math.abs(amountMinor))}`;
}

export function numberText(value: number, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits }).format(value);
}

export function percentText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${numberText(value, 1)}%`;
}

export function dateTime(value: string | Date): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));
}

export function dateOnly(value: string | Date): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: 'medium',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));
}

export function timeOnly(value: string | Date): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));
}

/** Formats a YYYY-MM-DD business date for display without shifting it through time zones. */
export function businessDateLabel(date: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) return date;
  return new Intl.DateTimeFormat(intlLocale(), { ...options, timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

/** Converts Arabic-Indic (٠-٩) and Persian (۰-۹) digits and the Arabic decimal separator to ASCII. */
export function normalizeDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .trim();
}

/** The current business date: before 08:00 Cairo time it is still the previous day's business. */
export function businessToday(now = new Date()): string {
  // cairoDate already applies the 08:00 business-day cutoff; do not shift again.
  return cairoDate(now);
}

export type PeriodPreset = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'custom';

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

/**
 * Business-day ranges (08:00 → 08:00 Cairo) for the period filters, plus the matching
 * previous period of the same length for comparisons.
 */
export function periodRange(
  preset: PeriodPreset,
  custom?: { from: string; to: string },
  now = new Date(),
): { from: string; to: string; compareFrom: string; compareTo: string; fromDate: string; toDate: string } {
  const today = businessToday(now);
  let fromDate = today;
  let toDate = today;
  let compare: { fromDate: string; toDate: string } | null = null;
  if (preset === 'yesterday') {
    fromDate = toDate = shiftDate(today, -1);
  } else if (preset === 'week') {
    const [year, month, day] = today.split('-').map(Number);
    const weekday = new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay(); // 0 = Sunday
    const sinceSaturday = (weekday + 1) % 7; // Egyptian week starts on Saturday
    fromDate = shiftDate(today, -sinceSaturday);
    compare = { fromDate: shiftDate(fromDate, -7), toDate: shiftDate(today, -7) };
  } else if (preset === 'month') {
    fromDate = `${today.slice(0, 7)}-01`;
    const previousMonthStart = shiftDate(fromDate, -1).slice(0, 7) + '-01';
    const elapsed = Number(today.slice(8, 10)) - 1;
    const previousMonthEnd = shiftDate(fromDate, -1);
    const sameDay = shiftDate(previousMonthStart, elapsed);
    compare = { fromDate: previousMonthStart, toDate: sameDay > previousMonthEnd ? previousMonthEnd : sameDay };
  } else if (preset === 'lastMonth') {
    toDate = shiftDate(`${today.slice(0, 7)}-01`, -1);
    fromDate = `${toDate.slice(0, 7)}-01`;
    const beforeEnd = shiftDate(fromDate, -1);
    compare = { fromDate: `${beforeEnd.slice(0, 7)}-01`, toDate: beforeEnd };
  } else if (preset === 'custom' && custom?.from && custom.to) {
    fromDate = custom.from <= custom.to ? custom.from : custom.to;
    toDate = custom.from <= custom.to ? custom.to : custom.from;
  }
  if (!compare) {
    const [fy, fm, fd] = fromDate.split('-').map(Number);
    const [ty, tm, td] = toDate.split('-').map(Number);
    const days = Math.round((Date.UTC(ty!, tm! - 1, td!) - Date.UTC(fy!, fm! - 1, fd!)) / 86_400_000) + 1;
    compare = { fromDate: shiftDate(fromDate, -days), toDate: shiftDate(fromDate, -1) };
  }
  return {
    from: cairoBusinessDayBounds(fromDate).from.toISOString(),
    to: cairoBusinessDayBounds(toDate).to.toISOString(),
    compareFrom: cairoBusinessDayBounds(compare.fromDate).from.toISOString(),
    compareTo: cairoBusinessDayBounds(compare.toDate).to.toISOString(),
    fromDate,
    toDate,
  };
}

export function businessDate(value: string | Date): string {
  return cairoDate(new Date(value));
}

export function dateInputToday(): string {
  return cairoDate(new Date());
}

export function localDayBounds(date: string): { from: string; to: string } {
  const from = cairoDateTimeUtc(date, 0, 0, 0);
  const to = cairoDateTimeUtc(nextCalendarDate(date), 0, 0, 0);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function businessDayBounds(date: string, businessStartHour = 8): { from: string; to: string } {
  if (businessStartHour === 8) {
    const bounds = cairoBusinessDayBounds(date);
    return { from: bounds.from.toISOString(), to: bounds.to.toISOString() };
  }
  const from = cairoDateTimeUtc(date, businessStartHour, 0, 0);
  const to = cairoDateTimeUtc(nextCalendarDate(date), businessStartHour, 0, 0);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function monthBounds(date: string): { from: string; to: string } {
  const month = /^\d{4}-\d{2}$/.test(date) ? date : date.slice(0, 7);
  const bounds = cairoMonthBounds(month);
  return {
    from: bounds.from.toISOString(),
    to: bounds.to.toISOString(),
  };
}

export function calendarMonthToday(): string {
  return cairoCalendarMonth(new Date());
}
