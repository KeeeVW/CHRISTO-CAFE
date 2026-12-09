import { describe, expect, it } from 'vitest';
import { businessDate, businessDayBounds, calendarMonthToday, localDayBounds, monthBounds } from './format';
import {
  cairoBusinessDayBounds,
  cairoCalendarMonth,
  cairoDate as cairoBusinessDate,
  cairoMonthBounds,
} from '@christo-cafe/contracts';

const cairoDate = (value: string) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value)).map(({ type, value: part }) => [type, part]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};

describe('localDayBounds', () => {
  it.each(['2025-04-25', '2025-10-30'])('returns exact Cairo date boundaries around DST for %s', (day) => {
    const { from, to } = localDayBounds(day);
    expect(cairoDate(from)).toBe(day);
    const [year, month, date] = day.split('-').map(Number);
    const next = new Date(Date.UTC(year!, month! - 1, date! + 1)).toISOString().slice(0, 10);
    expect(cairoDate(to)).toBe(next);
    const durationHours = (new Date(to).getTime() - new Date(from).getTime()) / 3_600_000;
    expect(durationHours).toBeGreaterThanOrEqual(23);
    expect(durationHours).toBeLessThanOrEqual(25);
  });

  it('rejects invalid calendar dates', () => {
    expect(() => localDayBounds('2025-02-30')).toThrow('valid YYYY-MM-DD');
  });
});

describe('businessDayBounds', () => {
  it('uses a Cairo 08:00 business day boundary', () => {
    const { from, to } = businessDayBounds('2025-10-21');
    expect(from).toBe('2025-10-21T05:00:00.000Z');
    expect(to).toBe('2025-10-22T05:00:00.000Z');
  });

  it('assigns instants before, at, and after 08:00 Cairo to the correct business date', () => {
    const boundary = cairoBusinessDayBounds('2025-10-21').from;
    expect(cairoBusinessDate(new Date(boundary.getTime() - 1))).toBe('2025-10-20');
    expect(cairoBusinessDate(boundary)).toBe('2025-10-21');
    expect(cairoBusinessDate(new Date(boundary.getTime() + 1))).toBe('2025-10-21');
  });
});

describe('businessDate', () => {
  it('uses the 08:00 Africa/Cairo business-day boundary', () => {
    expect(businessDate('2025-10-21T04:59:59.999Z')).toBe('2025-10-20');
    expect(businessDate('2025-10-21T05:00:00.000Z')).toBe('2025-10-21');
  });
});

describe('monthBounds', () => {
  it('starts and ends at the Cairo month boundaries', () => {
    const { from, to } = monthBounds('2025-10-21');
    expect(from).toBe('2025-09-30T21:00:00.000Z');
    expect(to).toBe('2025-10-31T22:00:00.000Z');
  });

  it.each([
    ['2025-01', '2024-12-31T22:00:00.000Z', '2025-01-31T22:00:00.000Z'],
    ['2025-12', '2025-11-30T22:00:00.000Z', '2025-12-31T22:00:00.000Z'],
  ])('uses the Cairo calendar month for %s', (month, expectedFrom, expectedTo) => {
    expect(cairoMonthBounds(month)).toEqual({
      from: new Date(expectedFrom),
      to: new Date(expectedTo),
    });
  });

  it('reports the Cairo calendar month independently from business day', () => {
    expect(cairoCalendarMonth(new Date('2026-10-24T00:00:00.000Z'))).toBe('2026-10');
    expect(calendarMonthToday()).toMatch(/^\d{4}-\d{2}$/);
  });

  it('rejects invalid month inputs', () => {
    expect(() => monthBounds('2025-13-03')).toThrow('valid YYYY-MM');
  });
});
