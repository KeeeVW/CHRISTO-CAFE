export const BUSINESS_TIME_ZONE = 'Africa/Cairo';
export const BUSINESS_DAY_START_HOUR = 8;

const cairoFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function parseDate(value: string): [number, number, number] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Date must use YYYY-MM-DD format');
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  if (date.toISOString().slice(0, 10) !== value) throw new Error('Date must be a valid YYYY-MM-DD value');
  return [year!, month!, day!];
}

function partsAt(value: Date): Record<string, string> {
  return Object.fromEntries(
    cairoFormatter.formatToParts(value).map(({ type, value: part }) => [type, part]),
  );
}

function cairoWallClockKey(value: Date): string {
  const parts = partsAt(value);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function addCalendarDays(date: string, offset: number): string {
  const [year, month, day] = parseDate(date);
  const result = new Date(Date.UTC(year, month - 1, day + offset));
  return result.toISOString().slice(0, 10);
}

function cairoWallClockToUtc(date: string, hour: number): Date {
  const [year, month, day] = parseDate(date);
  const target = `${date}T${String(hour).padStart(2, '0')}:00:00`;
  const targetEpoch = Date.UTC(year, month - 1, day, hour);
  let before = targetEpoch - 36 * 60 * 60 * 1000;
  let after = targetEpoch + 36 * 60 * 60 * 1000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (cairoWallClockKey(new Date(middle)) < target) before = middle;
    else after = middle;
  }
  return new Date(after);
}

export function cairoDate(value: Date): string {
  const parts = partsAt(value);
  const calendarDate = `${parts.year}-${parts.month}-${parts.day}`;
  return Number(parts.hour) < BUSINESS_DAY_START_HOUR
    ? addCalendarDays(calendarDate, -1)
    : calendarDate;
}

export function cairoCalendarMonth(value: Date): string {
  const parts = partsAt(value);
  return `${parts.year}-${parts.month}`;
}

export function cairoBusinessDayBounds(date: string): { from: Date; to: Date } {
  parseDate(date);
  return {
    from: cairoWallClockToUtc(date, BUSINESS_DAY_START_HOUR),
    to: cairoWallClockToUtc(addCalendarDays(date, 1), BUSINESS_DAY_START_HOUR),
  };
}

export function cairoMonthBounds(month: string): { from: Date; to: Date } {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Month must use YYYY-MM format');
  const [year, monthNumber] = month.split('-').map(Number);
  if (monthNumber! < 1 || monthNumber! > 12) throw new Error('Month must be a valid YYYY-MM value');
  const first = `${month}-01`;
  const next = monthNumber === 12
    ? `${String(year! + 1).padStart(4, '0')}-01-01`
    : `${month.slice(0, 4)}-${String(monthNumber! + 1).padStart(2, '0')}-01`;
  return {
    from: cairoWallClockToUtc(first, 0),
    to: cairoWallClockToUtc(next, 0),
  };
}
