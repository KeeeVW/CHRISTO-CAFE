import type { PaymentMethod } from '@christo-cafe/contracts';

/** A product as the point of sale shows it. */
export type CatalogProduct = {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  basePriceMinor: number | null;
  category: { id: string; name: string } | null;
  options: Array<{ id: string; name: string; priceAdjustmentMinor: number }>;
};

export type SaleLineRecord = {
  id?: string;
  productId: string;
  productName: string;
  optionId: string | null;
  optionName: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
};

/** A recorded sale (receipt), as shown in history and printed on receipts. */
export type SaleRecord = {
  id: string;
  userId: string;
  shiftId: string;
  receiptNumber: number;
  shiftNumber?: number;
  shiftName?: string;
  cashierName?: string;
  cashierUsername?: string;
  occurredAt: string;
  orderType: 'DINE_IN' | 'TAKEAWAY';
  paymentMethod?: PaymentMethod | null;
  customerName?: string | null;
  tableNumber?: number | null;
  totalMinor: number;
  lines: SaleLineRecord[];
};

/** A sale as the API returns it. */
export type RemoteSale = Omit<SaleRecord, 'lines'> & {
  user?: { displayName: string; username: string };
  shift?: { shiftNumber: number; shiftName: string };
  lines: Array<{
    id: string;
    productId: string;
    productNameSnapshot: string;
    optionId?: string | null;
    optionNameSnapshot: string | null;
    quantity: string;
    unitPriceMinor: number;
    lineTotalMinor: number;
  }>;
};

export function remoteSaleToRecord(sale: RemoteSale): SaleRecord {
  return {
    ...sale,
    shiftNumber: sale.shift?.shiftNumber ?? sale.shiftNumber,
    shiftName: sale.shift?.shiftName ?? sale.shiftName,
    cashierName: sale.user?.displayName ?? sale.cashierName,
    cashierUsername: sale.user?.username ?? sale.cashierUsername,
    lines: sale.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      productName: line.productNameSnapshot,
      optionId: line.optionId ?? null,
      optionName: line.optionNameSnapshot,
      quantity: Number(line.quantity),
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
    })),
  };
}

/** An open bill kept aside for a table or a named customer until they pay. */
export type HeldOrder = {
  id: string;
  orderNumber: number;
  label: string | null;
  tableNumber: number | null;
  orderType: 'DINE_IN' | 'TAKEAWAY';
  note: string | null;
  lines: Array<{
    productId: string;
    optionId: string | null;
    productName: string;
    optionName: string | null;
    quantity: string;
    unitPriceMinor: number;
  }>;
  totalMinor: number;
  createdAt: string;
  updatedAt: string;
  creator: { id: string; displayName: string; username: string };
};

export type LowStockItem = {
  id: string;
  name: string;
  category: string | null;
  unit: string;
  quantityOnHand: string;
  reorderThreshold: string;
  status: 'OUT' | 'LOW';
};

export type CashReconciliation = {
  openingCashMinor: number;
  cashSalesMinor: number;
  instapaySalesMinor: number;
  unspecifiedSalesMinor: number;
  cashExpensesMinor: number;
  instapayExpensesMinor: number;
  otherExpensesMinor: number;
  expectedCashBeforeExpensesMinor: number;
  expectedCashAfterExpensesMinor: number;
  expectedInstapayMinor: number;
};
