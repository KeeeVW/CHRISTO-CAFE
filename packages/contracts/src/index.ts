import { z } from 'zod';
export {
  BUSINESS_DAY_START_HOUR,
  BUSINESS_TIME_ZONE,
  cairoBusinessDayBounds,
  cairoCalendarMonth,
  cairoDate,
  cairoMonthBounds,
} from './business-time';

const uuid = z.string().uuid();
const moneyMinor = z.number().int().nonnegative().max(2_000_000_000);
const quantity = z.string().regex(/^\d+(?:\.\d{1,3})?$/);

export const orderTypeSchema = z.enum(['DINE_IN', 'TAKEAWAY']);
export const paymentMethodSchema = z.enum(['CASH', 'INSTAPAY']);

export const MAX_TABLES = 200;
const tableNumber = z.number().int().min(1).max(MAX_TABLES);

export const saleLineInputSchema = z.object({
  productId: uuid,
  optionId: uuid.nullable().optional(),
  // Name of the option as shown to the cashier; kept if the option was renamed or removed since.
  optionName: z.string().trim().max(120).nullable().optional(),
  quantity,
  // The price the customer was charged for one unit.
  cachedUnitPriceMinor: moneyMinor,
});

export const saleSyncEventSchema = z.object({
  eventId: uuid,
  actorId: uuid,
  type: z.literal('SALE'),
  occurredAt: z.string().datetime(),
  payload: z.object({
    id: uuid,
    shiftId: uuid,
    orderType: orderTypeSchema,
    paymentMethod: paymentMethodSchema.nullable().optional(),
    customerName: z.string().trim().max(120).nullable().default(null),
    tableNumber: tableNumber.nullable().optional(),
    // Set when the sale pays an open (held) bill; the bill is closed in the same transaction.
    heldOrderId: uuid.nullable().optional(),
    lines: z.array(saleLineInputSchema).min(1).max(100),
  }),
});

export const shiftOpenSyncEventSchema = z.object({
  eventId: uuid,
  actorId: uuid,
  type: z.literal('SHIFT_OPEN'),
  occurredAt: z.string().datetime(),
  payload: z.object({
    id: uuid,
    openingCashMinor: moneyMinor.default(0),
    openingNote: z.string().trim().max(500).optional(),
  }),
});

export const shiftCloseSyncEventSchema = z.object({
  eventId: uuid,
  actorId: uuid,
  type: z.literal('SHIFT_CLOSE'),
  occurredAt: z.string().datetime(),
  payload: z.object({
    id: uuid,
    note: z.string().trim().max(500).optional(),
  }),
});

// Legacy (V1): returns are no longer recorded. The schema stays so that records
// still queued on a device can be answered with a clear conflict instead of an error.
export const returnSyncEventSchema = z.object({
  eventId: uuid,
  actorId: uuid,
  type: z.literal('RETURN'),
  occurredAt: z.string().datetime(),
  payload: z.object({
    id: uuid,
    amountMinor: moneyMinor.refine((amount) => amount > 0),
    returnedQuantity: quantity.optional(),
    reason: z.string().trim().min(1).max(500),
    saleId: uuid.nullable().optional(),
    saleLineId: uuid.nullable().optional(),
    productId: uuid.nullable().optional(),
    shiftId: uuid.nullable().optional(),
  }).refine((value) => !value.saleId || (Boolean(value.saleLineId) && Boolean(value.returnedQuantity)), {
    message: 'A sale-linked return requires a sale line and returned quantity',
    path: ['saleLineId'],
  }),
});

export const syncEventSchema = z.discriminatedUnion('type', [
  saleSyncEventSchema,
  shiftOpenSyncEventSchema,
  shiftCloseSyncEventSchema,
  returnSyncEventSchema,
]);

export const syncRequestSchema = z.object({
  events: z.array(syncEventSchema).min(1).max(100),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1).max(64).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(200),
});

export const createProductSchema = z.object({
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().max(64).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  categoryId: uuid.nullable().optional(),
  basePriceMinor: moneyMinor.nullable().optional(),
  directInventoryItemId: uuid.nullable().optional(),
  directStockQuantity: quantity.default('1'),
  options: z.array(z.object({
    id: uuid.optional(),
    name: z.string().trim().min(1).max(120),
    priceAdjustmentMinor: z.number().int().min(-2_000_000_000).max(2_000_000_000),
  })).max(100).default([]),
  recipe: z.array(z.object({
    inventoryItemId: uuid,
    unitId: uuid.optional(),
    quantity,
  })).max(100).default([]),
}).refine((product) => !product.directInventoryItemId || product.recipe.length === 0, {
  message: 'Choose direct stock or a recipe, not both',
  path: ['recipe'],
});

export const createInventoryItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().max(64).nullable().optional(),
  unit: z.string().trim().min(1).max(32),
  reorderThreshold: quantity,
  conversions: z.array(z.object({
    name: z.string().trim().min(1).max(32),
    factorToBase: z.string().regex(/^\d+(?:\.\d{1,6})?$/).refine((value) => Number(value) > 0),
  })).max(20).default([]),
});

export const createSupplierSchema = z.object({
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email().max(254).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  suppliedItems: z.string().trim().max(500).nullable().optional(),
});

export const updateSupplierSchema = createSupplierSchema.partial().extend({
  active: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'Provide at least one supplier field to update');

export const purchaseReceiptSchema = z.object({
  supplierId: uuid,
  reference: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  receivedAt: z.string().datetime(),
  lines: z.array(z.object({
    inventoryItemId: uuid,
    unitId: uuid.optional(),
    quantity,
    unitCostMinor: moneyMinor,
  })).min(1).max(100),
});

export const inventoryAdjustmentSchema = z.object({
  inventoryItemId: uuid,
  unitId: uuid.optional(),
  quantityDelta: z.string().regex(/^-?\d+(?:\.\d{1,3})?$/).refine((value) => Number(value) !== 0),
  reason: z.string().trim().min(1).max(500),
});

export const createUserSchema = z.object({
  username: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9._-]+$/).transform((value) => value.toLowerCase()),
  displayName: z.string().trim().min(1).max(120),
  password: z.string().min(12).max(200),
  role: z.enum(['ADMIN', 'CASHIER']),
});

export const updateUserSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  password: z.string().min(12).max(200).optional(),
  role: z.enum(['ADMIN', 'CASHIER']).optional(),
}).refine((value) => Object.keys(value).length > 0, 'Provide at least one user field to update');

export const adminReturnsQuerySchema = z.object({
  reason: z.string().trim().max(500).optional(),
  minAmountMinor: z.coerce.number().int().nonnegative().optional(),
  maxAmountMinor: z.coerce.number().int().nonnegative().optional(),
  amountMinor: z.coerce.number().int().nonnegative().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  shiftId: uuid.optional(),
  userId: uuid.optional(),
  receiptNumber: z.coerce.number().int().positive().optional(),
  saleReference: uuid.optional(),
  productName: z.string().trim().max(160).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
}).refine((value) => value.minAmountMinor === undefined || value.maxAmountMinor === undefined || value.minAmountMinor <= value.maxAmountMinor, {
  message: 'Minimum amount must not exceed maximum amount',
  path: ['maxAmountMinor'],
}).refine((value) => value.amountMinor === undefined || (value.minAmountMinor === undefined && value.maxAmountMinor === undefined), {
  message: 'Use exact amount or a minimum/maximum range, not both',
  path: ['amountMinor'],
});

export const resetBusinessDataSchema = z.object({
  password: z.string().min(1).max(200),
  confirmation: z.literal('RESET BUSINESS DATA'),
  backupConfirmed: z.literal(true),
  offlinePolicyAccepted: z.literal(true),
});

export const setActiveSchema = z.object({
  active: z.boolean(),
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
});

export const inventoryMovementsQuerySchema = z.object({
  itemId: uuid.optional(),
});

// ---------------------------------------------------------------- V2: inventory

export const INVENTORY_UNITS = ['kg', 'g', 'L', 'ml', 'piece', 'pack', 'box', 'bottle', 'can', 'bag', 'carton', 'dozen'] as const;

/** Simple stock item: name, category, opening quantity, unit and unit price. */
export const simpleInventoryItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().max(80).nullable().optional(),
  unit: z.string().trim().min(1).max(32),
  quantity: quantity.default('0'),
  unitCostMinor: moneyMinor.nullable().optional(),
  reorderThreshold: quantity.default('0'),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const updateInventoryItemSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  // Price of one base unit; used for the cost of future sales.
  unitCostMinor: moneyMinor.nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  reorderThreshold: quantity.optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  active: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

/**
 * STOCK_IN adds stock (optionally with a unit price, which updates the average cost),
 * STOCK_OUT removes stock (waste, own use), ADJUSTMENT sets the counted quantity.
 */
export const stockMovementSchema = z.object({
  inventoryItemId: uuid,
  type: z.enum(['STOCK_IN', 'STOCK_OUT', 'ADJUSTMENT']),
  unitId: uuid.optional(),
  quantity,
  unitCostMinor: moneyMinor.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export const inventoryHistoryQuerySchema = z.object({
  itemId: uuid.optional(),
  type: z.enum(['PURCHASE', 'SALE', 'ADJUSTMENT', 'STOCK_IN', 'STOCK_OUT']).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const purchasesQuerySchema = z.object({
  supplierId: uuid.optional(),
  search: z.string().trim().max(160).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

// ---------------------------------------------------------------- V2: expenses

export const createExpenseSchema = z.object({
  amountMinor: moneyMinor.refine((amount) => amount > 0, 'The amount must be greater than zero'),
  description: z.string().trim().min(1, 'Write what the expense was for').max(500),
  categoryId: uuid.nullable().optional(),
  paymentMethod: paymentMethodSchema.nullable().optional(),
  occurredAt: z.string().datetime().optional(),
  shiftId: uuid.nullable().optional(),
});

export const updateExpenseSchema = createExpenseSchema.partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one expense field to update');

/** An expense a cashier pays from the drawer during their own open shift. */
export const cashierExpenseSchema = z.object({
  amountMinor: moneyMinor.refine((amount) => amount > 0, 'The amount must be greater than zero'),
  description: z.string().trim().min(1, 'Write what the expense was for').max(500),
  categoryId: uuid.nullable().optional(),
  paymentMethod: paymentMethodSchema.default('CASH'),
});

export const deleteExpenseSchema = z.object({
  reason: z.string().trim().min(1, 'Give a reason for deleting this expense').max(500),
});

export const expensesQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  categoryId: uuid.optional(),
  shiftId: uuid.optional(),
  search: z.string().trim().max(160).optional(),
  includeDeleted: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const expenseCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const updateExpenseCategorySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  active: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

// ---------------------------------------------------------------- V2: analytics

export const analyticsQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  compareFrom: z.string().datetime().optional(),
  compareTo: z.string().datetime().optional(),
  productId: uuid.optional(),
  categoryId: z.union([uuid, z.literal('none')]).optional(),
  shiftId: uuid.optional(),
  cashierId: uuid.optional(),
  paymentMethod: z.enum(['CASH', 'INSTAPAY', 'UNSPECIFIED']).optional(),
}).refine((value) => new Date(value.from) < new Date(value.to), {
  message: 'The start must be before the end',
  path: ['to'],
}).refine((value) => !value.compareFrom === !value.compareTo
  && (!value.compareFrom || new Date(value.compareFrom) < new Date(value.compareTo!)), {
  message: 'Give both comparison dates, with the start before the end',
  path: ['compareTo'],
});

// ---------------------------------------------------------------- V3: tables and open bills

export const heldOrderLineSchema = z.object({
  productId: uuid,
  optionId: uuid.nullable().optional(),
  productName: z.string().trim().min(1).max(160),
  optionName: z.string().trim().max(120).nullable().optional(),
  quantity,
  unitPriceMinor: moneyMinor,
});

export const heldOrderSchema = z.object({
  label: z.string().trim().max(120).nullable().optional(),
  tableNumber: tableNumber.nullable().optional(),
  orderType: orderTypeSchema.default('DINE_IN'),
  note: z.string().trim().max(500).nullable().optional(),
  lines: z.array(heldOrderLineSchema).min(1).max(100),
}).refine((value) => Boolean(value.label?.trim()) || Boolean(value.tableNumber), {
  message: 'Give the bill a name or a table number',
  path: ['label'],
});

export const cancelHeldOrderSchema = z.object({
  reason: z.string().trim().max(500).nullable().optional(),
});

export const RECEIPT_PAPER_WIDTHS = ['80', '58'] as const;
/** Printable width in printer dots (203 dpi): 72 mm on 80 mm paper, 48 mm on 58 mm paper. */
export const RECEIPT_WIDTH_DOTS: Record<(typeof RECEIPT_PAPER_WIDTHS)[number], number> = { '80': 576, '58': 384 };
export const MAX_RECEIPT_HEIGHT_DOTS = 6000;

export const settingsSchema = z.object({
  tableCount: z.number().int().min(0).max(MAX_TABLES),
  /** Windows printer queue for direct receipt printing; null = use the browser print window. */
  receiptPrinterName: z.string().trim().min(1).max(200).nullable(),
  receiptPaperWidth: z.enum(RECEIPT_PAPER_WIDTHS),
  /** Open the cash drawer (connected to the receipt printer) when a new sale's receipt is printed. */
  openDrawerOnSale: z.boolean(),
  /** Print the receipt (and open the drawer) as soon as a sale is completed, without the receipt window. */
  autoPrintReceipt: z.boolean(),
});
export const settingsUpdateSchema = settingsSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  'Send at least one setting to change',
);

/** A receipt drawn in the browser as a 1-bit image: rows of widthDots/8 bytes, most significant bit first, 1 = black. */
export const receiptRasterSchema = z.object({
  widthDots: z.union([z.literal(576), z.literal(384)]),
  heightDots: z.number().int().min(1).max(MAX_RECEIPT_HEIGHT_DOTS),
  rasterBase64: z.string().min(4).max(Math.ceil((576 / 8) * MAX_RECEIPT_HEIGHT_DOTS / 3) * 4 + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Invalid image data'),
});
export const receiptPrintSchema = receiptRasterSchema.extend({
  saleId: z.string().uuid(),
  /** Only honoured for the first print of a sale, and only when openDrawerOnSale is on. */
  openDrawer: z.boolean().default(false),
});
export const testPrintSchema = receiptRasterSchema.extend({
  printerName: z.string().trim().min(1).max(200).optional(),
  openDrawer: z.boolean().default(false),
});

export type HeldOrderInput = z.infer<typeof heldOrderSchema>;
export type HeldOrderLine = z.infer<typeof heldOrderLineSchema>;
export type AppSettings = z.infer<typeof settingsSchema>;
export type ReceiptPrintRequest = z.infer<typeof receiptPrintSchema>;
export type TestPrintRequest = z.infer<typeof testPrintSchema>;
export type SyncEvent = z.infer<typeof syncEventSchema>;
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;
export type ExpensesQuery = z.infer<typeof expensesQuerySchema>;
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;
export type SyncRequest = z.infer<typeof syncRequestSchema>;
export type CreateProduct = z.infer<typeof createProductSchema>;
export type PurchaseReceipt = z.infer<typeof purchaseReceiptSchema>;
export type AdminReturnsQuery = z.infer<typeof adminReturnsQuerySchema>;
export type SafeUser = {
  id: string;
  username: string;
  displayName: string;
  role: 'ADMIN' | 'CASHIER';
};
