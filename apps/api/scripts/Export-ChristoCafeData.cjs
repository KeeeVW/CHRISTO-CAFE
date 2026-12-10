const fs = require('node:fs/promises');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { config } = require('dotenv');
const { Prisma, PrismaClient } = require('@prisma/client');

const projectRoot = path.resolve(__dirname, '../../..');
config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? path.join(projectRoot, '.env') });

const tables = [
  ['Category', 'category'],
  ['Product', 'product'],
  ['ProductOption', 'productOption'],
  ['InventoryItem', 'inventoryItem'],
  ['InventoryUnit', 'inventoryUnit'],
  ['RecipeLine', 'recipeLine'],
  ['Supplier', 'supplier'],
  ['Purchase', 'purchase'],
  ['PurchaseLine', 'purchaseLine'],
  ['Shift', 'shift'],
  ['ReceiptSequence', 'receiptSequence'],
  ['Sale', 'sale'],
  ['SaleLine', 'saleLine'],
  ['ReturnRecord', 'returnRecord'],
  ['StockMovement', 'stockMovement'],
  ['ExpenseCategory', 'expenseCategory'],
  ['Expense', 'expense'],
  ['AuditEvent', 'auditEvent'],
  ['SyncReceipt', 'syncReceipt'],
  ['User', 'user', {
    select: {
      id: true,
      username: true,
      displayName: true,
      role: true,
      active: true,
      createdAt: true,
      updatedAt: true,
    },
  }],
];

function cellValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Prisma.Decimal) return value.toString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function csvCell(value) {
  let text = cellValue(value);
  if (typeof value === 'string' && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function safeSheetName(name, used) {
  let candidate = name.replace(/[\\/?*:[\]]/g, ' ').slice(0, 31) || 'Data';
  let suffix = 1;
  while (used.has(candidate)) {
    const tail = ` ${suffix++}`;
    candidate = `${name.slice(0, 31 - tail.length)}${tail}`;
  }
  used.add(candidate);
  return candidate;
}

async function main() {
  const outputDirectory = process.argv[2];
  if (!outputDirectory) throw new Error('Provide the backup run directory as the first argument.');
  await fs.mkdir(outputDirectory, { recursive: true });
  const csvDirectory = path.join(outputDirectory, 'csv');
  await fs.mkdir(csvDirectory, { recursive: true });

  const prisma = new PrismaClient();
  try {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'CHRISTO CAFE';
    workbook.created = new Date();
    workbook.modified = new Date();
    const usedSheetNames = new Set();
    const rowCounts = {};

    await prisma.$transaction(async (transaction) => {
      for (const [tableName, delegateName, options = {}] of tables) {
        const rows = await transaction[delegateName].findMany(options);
        if (rows.length > 1_048_575) {
          throw new Error(`${tableName} has too many rows for one Excel worksheet.`);
        }
        const model = Prisma.dmmf.datamodel.models.find((candidate) => candidate.name === tableName);
        const excluded = tableName === 'User' ? new Set(['passwordHash']) : new Set();
        const columns = model.fields
          .filter((field) => field.kind !== 'object' && !excluded.has(field.name))
          .map((field) => field.name);
        const csvRows = [columns.map(csvCell).join(',')];
        for (const row of rows) {
          csvRows.push(columns.map((column) => csvCell(row[column])).join(','));
        }
        await fs.writeFile(
          path.join(csvDirectory, `${tableName}.csv`),
          `\uFEFF${csvRows.join('\r\n')}\r\n`,
          'utf8',
        );

        const worksheet = workbook.addWorksheet(safeSheetName(tableName, usedSheetNames));
        worksheet.columns = columns.map((column) => ({
          header: column,
          key: column,
          width: Math.min(Math.max(column.length + 2, 14), 40),
        }));
        worksheet.views = [{ state: 'frozen', ySplit: 1 }];
        if (columns.length) worksheet.autoFilter = {
          from: { row: 1, column: 1 },
          to: { row: 1, column: columns.length },
        };
        for (const row of rows) {
          const values = {};
          for (const column of columns) {
            const value = row[column];
            values[column] = value instanceof Prisma.Decimal
              ? value.toString()
              : value instanceof Date
                ? value
                : value !== null && typeof value === 'object'
                  ? JSON.stringify(value)
                  : value;
          }
          worksheet.addRow(values);
        }
        worksheet.getRow(1).font = { bold: true };
        rowCounts[tableName] = rows.length;
      }
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10000,
      timeout: 300000,
    });

    const workbookPath = path.join(outputDirectory, 'CHRISTO-CAFE-Data.xlsx');
    await workbook.xlsx.writeFile(workbookPath);
    console.log(JSON.stringify({ workbookPath, csvDirectory, rowCounts }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('Business data export failed:', error);
  process.exitCode = 1;
});
