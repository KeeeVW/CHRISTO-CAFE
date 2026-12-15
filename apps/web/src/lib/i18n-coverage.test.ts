// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyLocale, hasTranslation, localeForRole, t, tError } from './i18n';
import { PRESETS } from '../components/period-filter';

/** Screens and components a Morning / Night cashier can reach. Every t('…') literal must have Arabic. */
const CASHIER_VISIBLE = [
  'components/app-shell.tsx',
  'components/period-filter.tsx',
  'components/receipt-dialog.tsx',
  'components/shift-report-dialog.tsx',
  'components/shift-session-dialogs.tsx',
  'components/pos-dialogs.tsx',
  'components/session-watchers.tsx',
  'components/low-stock-card.tsx',
  'pages/dashboard-page.tsx',
  'pages/pos-page.tsx',
  'pages/records-pages.tsx',
  'auth/login-page.tsx',
];

function literals(file: string): string[] {
  const source = readFileSync(resolve(__dirname, '..', file), 'utf8');
  const found = new Set<string>();
  for (const match of source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) found.add(match[1]!.replace(/\\'/g, "'"));
  for (const match of source.matchAll(/\bt\(\s*`([^`$]*)`/g)) found.add(match[1]!);
  return [...found];
}

describe('Arabic coverage for cashier screens', () => {
  it.each(CASHIER_VISIBLE)('%s has an Arabic translation for every t() string', (file) => {
    const missing = literals(file).filter((text) => !hasTranslation(text));
    expect(missing).toEqual([]);
  });

  it('translates the period presets and greetings used with template strings', () => {
    for (const preset of PRESETS) expect(hasTranslation(preset.label)).toBe(true);
    for (const greeting of ['Good morning', 'Good afternoon', 'Good evening']) {
      expect(hasTranslation(`${greeting}, {name}`)).toBe(true);
    }
  });
});

describe('locale behaviour', () => {
  it('chooses Arabic for cashiers and English for administrators', () => {
    expect(localeForRole('CASHIER')).toBe('ar');
    expect(localeForRole('ADMIN')).toBe('en');
  });

  it('switches text direction and substitutes variables', () => {
    applyLocale('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toMatch(/^ar/);
    expect(t('Receipt #{number}', { number: 12 })).toContain('12');
    expect(t('Cash')).not.toBe('Cash');
    applyLocale('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(t('Cash')).toBe('Cash');
  });

  it('translates known server errors for cashiers and leaves unknown text readable', () => {
    applyLocale('ar');
    expect(tError('Cannot reach the CHRISTO CAFE server on this computer. Start the application with the CHRISTO CAFE shortcut and try again. An internet connection is not required.')).not.toMatch(/Cannot reach/);
    expect(tError('Some unexpected detail')).toContain('Some unexpected detail');
    applyLocale('en');
  });
});
