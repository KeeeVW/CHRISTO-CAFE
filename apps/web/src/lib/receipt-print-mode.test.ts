import { describe, expect, it } from 'vitest';
import { getReceiptPrintMode, initializeReceiptPrintMode } from './receipt-print-mode';

function createStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe('receipt print mode', () => {
  it('defaults to the browser print dialog', () => {
    expect(getReceiptPrintMode(createStorage())).toBe('dialog');
  });

  it.each(['dialog', 'kiosk'] as const)('persists launcher mode %s and removes its query parameter', (mode) => {
    const storage = createStorage();
    const initialized = initializeReceiptPrintMode(`?printMode=${mode}&keep=1`, storage);

    expect(initialized.mode).toBe(mode);
    expect(initialized.cleanedSearch).toBe('?keep=1');
    expect(getReceiptPrintMode(storage)).toBe(mode);
  });

  it('does not accept an unknown print mode', () => {
    const storage = createStorage();

    expect(initializeReceiptPrintMode('?printMode=unrestricted', storage)).toEqual({
      mode: 'dialog',
      cleanedSearch: '?printMode=unrestricted',
    });
  });

  it('does not retain a previous kiosk setting when the launcher requests dialog mode', () => {
    const storage = createStorage({ 'christo-cafe-print-mode': 'kiosk' });

    expect(initializeReceiptPrintMode('?printMode=dialog', storage).mode).toBe('dialog');
  });
});
