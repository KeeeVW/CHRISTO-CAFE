import {
  cairoBusinessDayBounds,
  cairoCalendarMonth,
  cairoDate,
  cairoMonthBounds,
} from '@christo-cafe/contracts';

export const currency = new Intl.NumberFormat('en-EG', {
  style: 'currency',
  currency: 'EGP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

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
  return currency.format(amountMinor / 100);
}

export function dateTime(value: string | Date): string {
  return new Intl.DateTimeFormat('en-EG', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));
}

export function dateOnly(value: string | Date): string {
  return new Intl.DateTimeFormat('en-EG', {
    dateStyle: 'medium',
    timeZone: 'Africa/Cairo',
  }).format(new Date(value));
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
