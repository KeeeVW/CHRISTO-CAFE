import { Prisma } from '@prisma/client';
import { settingsSchema, type AppSettings } from '@christo-cafe/contracts';

type Db = Prisma.TransactionClient | { appSetting: Prisma.TransactionClient['appSetting'] };

export const DEFAULT_SETTINGS: AppSettings = {
  tableCount: 0,
  receiptPrinterName: null,
  receiptPaperWidth: '80',
  openDrawerOnSale: true,
  autoPrintReceipt: true,
};

/** Reads the administrator settings; missing or invalid values fall back to the defaults. */
export async function readSettings(db: Db): Promise<AppSettings> {
  const rows = await db.appSetting.findMany();
  const raw = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  // Each value is checked on its own, so one bad stored value cannot reset the others.
  const result: AppSettings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof AppSettings>) {
    if (!(key in raw)) continue;
    const parsed = settingsSchema.shape[key].safeParse(raw[key]);
    if (parsed.success) (result as Record<string, unknown>)[key] = parsed.data;
  }
  return result;
}

export async function readTableCount(db: Db): Promise<number> {
  return (await readSettings(db)).tableCount;
}
