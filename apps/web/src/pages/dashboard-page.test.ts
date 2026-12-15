import { describe, expect, it } from 'vitest';
import { cairoGreeting } from './dashboard-page';

describe('cairoGreeting', () => {
  it('uses Cairo local hours', () => {
    // Cairo is UTC+2 in December.
    expect(cairoGreeting(new Date('2026-12-09T22:45:00Z'))).toBe('Good evening'); // 00:45
    expect(cairoGreeting(new Date('2026-12-10T07:00:00Z'))).toBe('Good morning'); // 09:00
    expect(cairoGreeting(new Date('2026-12-10T12:00:00Z'))).toBe('Good afternoon'); // 14:00
    expect(cairoGreeting(new Date('2026-12-10T17:30:00Z'))).toBe('Good evening'); // 19:30
  });
});
