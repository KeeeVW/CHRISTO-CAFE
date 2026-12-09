export type ReceiptPrintMode = 'dialog' | 'kiosk';

const RECEIPT_PRINT_MODE_KEY = 'christo-cafe-print-mode';

export function initializeReceiptPrintMode(
  search: string,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
): { mode: ReceiptPrintMode; cleanedSearch: string } {
  const parameters = new URLSearchParams(search);
  const requestedMode = parameters.get('printMode');
  if (requestedMode === 'dialog' || requestedMode === 'kiosk') {
    storage.setItem(RECEIPT_PRINT_MODE_KEY, requestedMode);
    parameters.delete('printMode');
  }
  return {
    mode: storage.getItem(RECEIPT_PRINT_MODE_KEY) === 'kiosk' ? 'kiosk' : 'dialog',
    cleanedSearch: parameters.toString() ? `?${parameters}` : '',
  };
}

export function getReceiptPrintMode(
  storage: Pick<Storage, 'getItem'>,
): ReceiptPrintMode {
  return storage.getItem(RECEIPT_PRINT_MODE_KEY) === 'kiosk' ? 'kiosk' : 'dialog';
}
