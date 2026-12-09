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

export const saleLineInputSchema = z.object({
  productId: uuid,
  optionId: uuid.nullable().optional(),
  quantity,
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
});

export const purchaseReceiptSchema = z.object({
  supplierId: uuid,
  reference: z.string().trim().max(100).nullable().optional(),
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

export type SyncEvent = z.infer<typeof syncEventSchema>;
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
