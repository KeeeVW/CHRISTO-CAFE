/**
 * Helper used by scripts\Backup-ChristoCafe.ps1 (it runs without the API):
 *
 *   node dist/reports/backup-cli.js workbooks <folder>   writes the monthly Excel files for the
 *                                                         current and the previous business month
 *   node dist/reports/backup-cli.js row-counts           prints the row count of every table
 *
 * Output is one JSON line. DATABASE_URL comes from the environment or the application .env file.
 */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { businessMonthOf, monthlyWorkbookBuffer, previousMonth, workbookFileName } from './monthly-workbook';

config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(__dirname, '../../../../.env'), quiet: true });

const TABLES = [
  'User', 'Session', 'Category', 'Product', 'ProductOption', 'InventoryItem', 'InventoryUnit', 'RecipeLine',
  'Supplier', 'Purchase', 'PurchaseLine', 'Shift', 'ReceiptSequence', 'Sale', 'SaleLine', 'ReturnRecord',
  'StockMovement', 'AuditEvent', 'SyncReceipt', 'ExpenseCategory', 'Expense', 'HeldOrder', 'AppSetting',
];

async function writeWorkbooks(prisma: PrismaClient, folder: string) {
  await mkdir(folder, { recursive: true });
  const now = new Date();
  const current = businessMonthOf(now);
  const files: string[] = [];
  for (const month of [previousMonth(current), current]) {
    const target = join(folder, workbookFileName(month));
    const temporary = `${target}.tmp`;
    await writeFile(temporary, await monthlyWorkbookBuffer(prisma, month, now));
    try {
      await rename(temporary, target);
    } catch (error) {
      // The file is open in Excel: keep the new copy next to it instead of failing the backup.
      if ((error as NodeJS.ErrnoException).code !== 'EPERM' && (error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
      const fallback = target.replace(/\.xlsx$/, ' (جديد).xlsx');
      await rename(temporary, fallback);
      files.push(fallback);
      continue;
    }
    files.push(target);
  }
  return { files };
}

async function rowCounts(prisma: PrismaClient) {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT COUNT(*)::bigint AS "count" FROM "${table}"`);
    counts[table] = Number(row?.count ?? 0);
  }
  return { rowCounts: counts };
}

async function main() {
  const [command, argument] = process.argv.slice(2);
  const prisma = new PrismaClient();
  try {
    let result: unknown;
    if (command === 'workbooks' && argument) result = await writeWorkbooks(prisma, argument);
    else if (command === 'row-counts') result = await rowCounts(prisma);
    else throw new Error('Usage: backup-cli.js workbooks <folder> | row-counts');
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
