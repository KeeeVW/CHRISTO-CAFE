import { RECEIPT_WIDTH_DOTS, type AppSettings } from '@christo-cafe/contracts';
import { api } from './api';
import { dateTime, money, numberText } from './format';
import { t } from './i18n';
import { renderReceiptRaster, type ReceiptBlock } from './receipt-raster';
import type { SaleRecord } from './records';

/** "Shift 2 — Receipt #14": the receipt's heading line. */
export function receiptNumberLabel(sale: SaleRecord): string {
  const shiftLabel = sale.shiftNumber
    ? t('Shift {number}', { number: sale.shiftNumber })
    : sale.shiftName ? t(sale.shiftName) : '';
  return `${shiftLabel ? `${shiftLabel} — ` : ''}${t('Receipt #{number}', { number: sale.receiptNumber })}`;
}

export function receiptCashier(sale: SaleRecord): { name: string; username: string } {
  return { name: sale.cashierName ?? '', username: sale.cashierUsername ?? '' };
}

/** The same receipt as ReceiptContent, as blocks for the printer image. */
export function receiptBlocks(sale: SaleRecord, receiptNumber = receiptNumberLabel(sale), cashier = receiptCashier(sale)): ReceiptBlock[] {
  const blocks: ReceiptBlock[] = [
    { kind: 'title', text: 'CHRISTO CAFE' },
    { kind: 'center', text: t('Customer receipt'), small: true },
    { kind: 'rule' },
    { kind: 'pair', label: t('Receipt'), value: receiptNumber, bold: true },
    { kind: 'pair', label: t('Cashier'), value: `${cashier.name || '—'}${cashier.username ? ` (${cashier.username})` : ''}` },
    { kind: 'pair', label: t('Date & time'), value: dateTime(sale.occurredAt) },
    { kind: 'pair', label: t('Order type'), value: sale.orderType === 'TAKEAWAY' ? t('Takeaway') : t('Dine-in') },
  ];
  if (sale.tableNumber) blocks.push({ kind: 'pair', label: t('Table'), value: numberText(sale.tableNumber), bold: true });
  if (sale.customerName?.trim()) {
    blocks.push({ kind: 'text', text: `${t('Invoice / Customer Name')}:`, bold: true });
    blocks.push({ kind: 'text', text: sale.customerName.trim(), bold: true });
  }
  blocks.push(
    {
      kind: 'pair',
      label: t('Payment Method'),
      value: sale.paymentMethod === 'CASH' ? t('Cash') : sale.paymentMethod === 'INSTAPAY' ? t('InstaPay') : t('Not recorded'),
      bold: true,
    },
    { kind: 'rule' },
  );
  for (const line of sale.lines) {
    blocks.push(
      { kind: 'text', text: `${line.productName}${line.optionName ? ` · ${line.optionName}` : ''}`, bold: true },
      { kind: 'pair', label: `${numberText(line.quantity)} × ${money(line.unitPriceMinor)}`, value: money(line.lineTotalMinor), small: true },
    );
  }
  blocks.push(
    { kind: 'rule' },
    { kind: 'total', label: t('TOTAL'), value: money(sale.totalMinor) },
    { kind: 'space' },
    { kind: 'center', text: t('Thank you for visiting CHRISTO CAFE'), small: true },
  );
  return blocks;
}


/**
 * Sends a saved sale's receipt straight to the receipt printer chosen in Settings.
 * openDrawer is only honoured by the server for the first print of a sale.
 */
export async function printReceiptDirect(sale: SaleRecord, settings: AppSettings, openDrawer: boolean): Promise<{ drawerOpened: boolean }> {
  const image = renderReceiptRaster(receiptBlocks(sale), RECEIPT_WIDTH_DOTS[settings.receiptPaperWidth], document.documentElement.dir === 'rtl');
  return api<{ drawerOpened: boolean }>('/print/receipt', {
    method: 'POST',
    body: JSON.stringify({ saleId: sale.id, openDrawer, ...image }),
  });
}
