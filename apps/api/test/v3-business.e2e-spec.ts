/**
 * V3 integration tests (isolated `<database>_test` database only): sales recorded directly at the
 * charged price, tables and open bills, cashier drawer expenses and the expected drawer, low stock,
 * purchase correction, the monthly Excel file, the clock check and administrator idle sign-out.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import ExcelJS from 'exceljs';
import request from 'supertest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { testDatabaseUrl } = require('./test-database.cjs') as { testDatabaseUrl: () => string };

process.env.DATABASE_URL = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

/* eslint-disable @typescript-eslint/no-require-imports */
const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
const { configureApp } = require('../src/app.setup') as typeof import('../src/app.setup');
const { PrismaService } = require('../src/prisma/prisma.service') as typeof import('../src/prisma/prisma.service');
const { SHIFT_BACKUP_RUNNER } = require('../src/business/business.service') as typeof import('../src/business/business.service');
const { businessMonthOf } = require('../src/reports/monthly-workbook') as typeof import('../src/reports/monthly-workbook');
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_ORIGIN = 'http://localhost:5800';
type Account = { id: string; username: string; password: string };
const password = () => randomBytes(18).toString('base64url');

describe('CHRISTO CAFE V3 features (integration, isolated test database)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  const admin: Account = { id: randomUUID(), username: 'v3-admin', password: password() };
  const morning: Account = { id: randomUUID(), username: 'morning-v3', password: password() };
  const night: Account = { id: randomUUID(), username: 'night-v3', password: password() };
  let adminCookie = '';
  let morningCookie = '';
  let nightCookie = '';
  const state: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const get = (path: string, cookie: string) => http().get(path).set('Cookie', cookie);
  const post = (path: string, cookie: string) => http().post(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie);
  const put = (path: string, cookie: string) => http().put(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie);
  const patch = (path: string, cookie: string) => http().patch(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie);

  async function signIn(account: Account): Promise<string> {
    const response = await http().post('/api/auth/login').set('Origin', WEB_ORIGIN)
      .send({ username: account.username, password: account.password }).expect(200);
    const cookie = [response.headers['set-cookie']].flat().find((value) => value?.startsWith('cafe_session='));
    if (!cookie) throw new Error('No session cookie was issued');
    return cookie.split(';')[0]!;
  }

  function sale(cookie: string, actorId: string, payload: Record<string, unknown>) {
    return post('/api/sync', cookie).send({ events: [{
      eventId: randomUUID(), actorId, type: 'SALE', occurredAt: new Date().toISOString(),
      payload: { id: randomUUID(), shiftId: state.shift, orderType: 'DINE_IN', paymentMethod: 'CASH', ...payload },
    }] }).expect(201);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SHIFT_BACKUP_RUNNER)
      .useValue(jest.fn().mockResolvedValue(undefined))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, WEB_ORIGIN);
    await app.init();
    prisma = app.get(PrismaService);

    const database = (await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`)[0]!.name;
    if (!database.endsWith('_test')) throw new Error(`Refusing to modify non-test database ${database}`);
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map(({ tablename }) => `"${tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
    for (const [account, role, displayName] of [
      [admin, 'ADMIN', 'V3 Administrator'],
      [morning, 'CASHIER', 'Morning Cashier'],
      [night, 'CASHIER', 'Night Cashier'],
    ] as const) {
      await prisma.user.create({
        data: { id: account.id, username: account.username, displayName, role, active: true, passwordHash: await hash(account.password, 4) },
      });
    }
    adminCookie = await signIn(admin);
    morningCookie = await signIn(morning);
    nightCookie = await signIn(night);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lets only the administrator set the number of tables', async () => {
    const defaults = { receiptPrinterName: null, receiptPaperWidth: '80', openDrawerOnSale: true, autoPrintReceipt: true };
    expect((await get('/api/settings', morningCookie).expect(200)).body).toEqual({ tableCount: 0, ...defaults });
    await patch('/api/admin/settings', morningCookie).send({ tableCount: 5 }).expect(403);
    await patch('/api/admin/settings', adminCookie).send({ tableCount: 500 }).expect(400);
    await patch('/api/admin/settings', adminCookie).send({ tableCount: 6 }).expect(200);
    expect((await get('/api/settings', morningCookie).expect(200)).body).toEqual({ tableCount: 6, ...defaults });
    await patch('/api/admin/settings', adminCookie).send({}).expect(400);
  });

  it('prepares stock, products and an open shift', async () => {
    const milk = await post('/api/admin/inventory/items', adminCookie).send({
      name: 'Milk', unit: 'L', quantity: '2', unitCostMinor: 3_000, reorderThreshold: '3',
    }).expect(201);
    const sugar = await post('/api/admin/inventory/items', adminCookie).send({ name: 'Sugar', unit: 'kg', quantity: '0' }).expect(201);
    await post('/api/admin/inventory/items', adminCookie).send({ name: 'Cups', unit: 'piece', quantity: '100', reorderThreshold: '10' }).expect(201);
    state.milk = milk.body.id;
    state.sugar = sugar.body.id;
    const latte = await post('/api/admin/products', adminCookie).send({
      name: 'Latte', basePriceMinor: 5_000, options: [{ name: 'Large', priceAdjustmentMinor: 1_000 }],
      recipe: [{ inventoryItemId: state.milk, quantity: '0.2' }],
    }).expect(201);
    state.latte = latte.body.id;
    const catalog = await get('/api/catalog', morningCookie).expect(200);
    state.large = catalog.body.find((product: { id: string }) => product.id === state.latte).options[0].id;

    state.shift = randomUUID();
    await post('/api/sync', morningCookie).send({ events: [{
      eventId: randomUUID(), actorId: morning.id, type: 'SHIFT_OPEN', occurredAt: new Date().toISOString(),
      payload: { id: state.shift, openingCashMinor: 10_000 },
    }] }).expect(201);
  });

  it('lists stock that ran out or reached its reorder level for cashiers and administrators', async () => {
    const forCashier = await get('/api/inventory/low-stock', morningCookie).expect(200);
    expect(forCashier.body.map((item: { name: string; status: string }) => `${item.name}:${item.status}`)).toEqual(['Sugar:OUT', 'Milk:LOW']);
    expect(forCashier.body[1]).toMatchObject({ unit: 'L', quantityOnHand: '2', reorderThreshold: '3' });
    await get('/api/inventory/low-stock', adminCookie).expect(200);
  });

  it('keeps product options when a product price is edited', async () => {
    const products = await get('/api/admin/products', adminCookie).expect(200);
    const latte = products.body.find((product: { id: string }) => product.id === state.latte);
    await patch(`/api/admin/products/${state.latte}`, adminCookie).send({
      name: 'Latte', basePriceMinor: 5_500, options: [{ name: 'Large', priceAdjustmentMinor: 1_500 }],
      recipe: [{ inventoryItemId: state.milk, quantity: '0.2' }],
      categoryId: latte.categoryId ?? null,
    }).expect(200);
    const catalog = await get('/api/catalog', morningCookie).expect(200);
    const updated = catalog.body.find((product: { id: string }) => product.id === state.latte);
    expect(updated).toMatchObject({ basePriceMinor: 5_500 });
    expect(updated.options).toEqual([expect.objectContaining({ id: state.large, name: 'Large', priceAdjustmentMinor: 1_500 })]);
  });

  it('records a sale at the price the customer was charged and audits the difference', async () => {
    const response = await sale(morningCookie, morning.id, {
      tableNumber: 2,
      lines: [{ productId: state.latte, quantity: '1', cachedUnitPriceMinor: 5_000 }],
    });
    expect(response.body.results[0]).toMatchObject({ status: 'SYNCED', receiptNumber: 1 });
    const stored = await prisma.sale.findFirstOrThrow({ where: { receiptNumber: 1, shiftId: state.shift } });
    expect(stored).toMatchObject({ totalMinor: 5_000, tableNumber: 2 });
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'SALE_COMPLETED', entityId: stored.id } });
    expect(JSON.stringify(audit.details)).toContain('priceDifferences');

    const wrongTable = await sale(morningCookie, morning.id, {
      tableNumber: 9,
      lines: [{ productId: state.latte, quantity: '1', cachedUnitPriceMinor: 5_500 }],
    });
    expect(wrongTable.body.results[0]).toMatchObject({ status: 'CONFLICT', message: 'Table 9 does not exist' });
  });

  it('keeps a bill open on a table, adds to it and takes payment once', async () => {
    await post('/api/held-orders', nightCookie).send({
      tableNumber: 4, lines: [{ productId: state.latte, productName: 'Latte', quantity: '1', unitPriceMinor: 5_500 }],
    }).expect(409);
    await post('/api/held-orders', adminCookie).send({
      tableNumber: 4, lines: [{ productId: state.latte, productName: 'Latte', quantity: '1', unitPriceMinor: 5_500 }],
    }).expect(403);
    await post('/api/held-orders', morningCookie).send({
      lines: [{ productId: state.latte, productName: 'Latte', quantity: '1', unitPriceMinor: 5_500 }],
    }).expect(400);

    const bill = await post('/api/held-orders', morningCookie).send({
      label: 'Ahmed', tableNumber: 4,
      lines: [{ productId: state.latte, productName: 'Latte', quantity: '1', unitPriceMinor: 5_500 }],
    }).expect(201);
    expect(bill.body).toMatchObject({ label: 'Ahmed', tableNumber: 4, totalMinor: 5_500, orderNumber: expect.any(Number) });
    state.bill = bill.body.id;

    const updated = await put(`/api/held-orders/${state.bill}`, morningCookie).send({
      label: 'Ahmed', tableNumber: 4,
      lines: [
        { productId: state.latte, productName: 'Latte', quantity: '2', unitPriceMinor: 5_500 },
        { productId: state.latte, optionId: state.large, productName: 'Latte', optionName: 'Large', quantity: '1', unitPriceMinor: 7_000 },
      ],
    }).expect(200);
    expect(updated.body.totalMinor).toBe(18_000);
    expect((await get('/api/held-orders', nightCookie).expect(200)).body).toHaveLength(1);
    const summary = await get('/api/shifts/current/summary', morningCookie).expect(200);
    expect(summary.body.openBills).toBe(1);

    const paid = await sale(morningCookie, morning.id, {
      tableNumber: 4, customerName: 'Ahmed', heldOrderId: state.bill, paymentMethod: 'INSTAPAY',
      lines: [
        { productId: state.latte, quantity: '2', cachedUnitPriceMinor: 5_500 },
        { productId: state.latte, optionId: state.large, quantity: '1', cachedUnitPriceMinor: 7_000 },
      ],
    });
    expect(paid.body.results[0]).toMatchObject({ status: 'SYNCED' });
    expect((await get('/api/held-orders', morningCookie).expect(200)).body).toHaveLength(0);
    const closed = await prisma.heldOrder.findUniqueOrThrow({ where: { id: state.bill } });
    expect(closed).toMatchObject({ status: 'PAID', closedBy: morning.id, saleId: expect.any(String) });

    const again = await sale(morningCookie, morning.id, {
      heldOrderId: state.bill, lines: [{ productId: state.latte, quantity: '1', cachedUnitPriceMinor: 5_500 }],
    });
    expect(again.body.results[0]).toMatchObject({ status: 'CONFLICT', message: 'This bill was already paid' });
    await put(`/api/held-orders/${state.bill}`, morningCookie).send({
      label: 'Ahmed', lines: [{ productId: state.latte, productName: 'Latte', quantity: '1', unitPriceMinor: 5_500 }],
    }).expect(409);

    const cancelled = await post('/api/held-orders', morningCookie).send({
      label: 'Walk-in', lines: [{ productId: state.latte, productName: 'Latte', quantity: '1', unitPriceMinor: 5_500 }],
    }).expect(201);
    await post(`/api/held-orders/${cancelled.body.id}/cancel`, morningCookie).send({ reason: 'Left' }).expect(201);
    expect((await get('/api/held-orders', morningCookie).expect(200)).body).toHaveLength(0);
  });

  it('lets the cashier record a drawer expense that lowers the expected drawer', async () => {
    const categories = await get('/api/expense-categories', morningCookie).expect(200);
    expect(Array.isArray(categories.body)).toBe(true);
    await post('/api/expenses', adminCookie).send({ amountMinor: 100, description: 'x' }).expect(403);
    await post('/api/expenses', nightCookie).send({ amountMinor: 100, description: 'Ice' }).expect(409);
    await post('/api/expenses', morningCookie).send({ amountMinor: 0, description: 'Ice' }).expect(400);
    const expense = await post('/api/expenses', morningCookie).send({ amountMinor: 1_500, description: 'Ice' }).expect(201);
    expect(expense.body).toMatchObject({ shiftId: state.shift, paymentMethod: 'CASH', amountMinor: 1_500 });
    await post('/api/expenses', morningCookie).send({ amountMinor: 700, description: 'Delivery', paymentMethod: 'INSTAPAY' }).expect(201);

    const summary = await get('/api/shifts/current/summary', morningCookie).expect(200);
    expect(summary.body.cash).toEqual({
      openingCashMinor: 10_000,
      cashSalesMinor: 5_000,
      instapaySalesMinor: 18_000,
      unspecifiedSalesMinor: 0,
      cashExpensesMinor: 1_500,
      instapayExpensesMinor: 700,
      otherExpensesMinor: 0,
      expectedCashBeforeExpensesMinor: 15_000,
      expectedCashAfterExpensesMinor: 13_500,
      expectedInstapayMinor: 17_300,
    });
    expect(summary.body.expenses).toHaveLength(2);

    const adminList = await get('/api/admin/expenses', adminCookie).expect(200);
    const records = adminList.body.records ?? adminList.body;
    expect(records.some((record: { description: string }) => record.description === 'Ice')).toBe(true);
  });

  it('corrects a purchase and recalculates the stock', async () => {
    const supplier = await post('/api/admin/suppliers', adminCookie).send({ name: 'Dairy Co' }).expect(201);
    const purchase = await post('/api/admin/purchases', adminCookie).send({
      supplierId: supplier.body.id, receivedAt: new Date().toISOString(),
      lines: [{ inventoryItemId: state.milk, quantity: '10', unitCostMinor: 3_000 }],
    }).expect(201);
    const before = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: state.milk } });

    await put(`/api/admin/purchases/${purchase.body.id}`, morningCookie).send({}).expect(403);
    await put(`/api/admin/purchases/${purchase.body.id}`, adminCookie).send({
      supplierId: supplier.body.id, receivedAt: new Date().toISOString(), reference: 'INV-7',
      lines: [{ inventoryItemId: state.milk, quantity: '8', unitCostMinor: 3_500 }],
    }).expect(200);
    const after = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: state.milk } });
    expect(after.quantityOnHand.minus(before.quantityOnHand).toNumber()).toBe(-2);
    const lines = await prisma.purchaseLine.findMany({ where: { purchaseId: purchase.body.id } });
    expect(lines).toHaveLength(1);
    expect(Number(lines[0]!.unitCostMinor)).toBe(3_500);
    expect(await prisma.auditEvent.count({ where: { action: 'PURCHASE_UPDATED', entityId: purchase.body.id } })).toBe(1);

    await patch(`/api/admin/inventory/${state.sugar}`, adminCookie).send({ unitCostMinor: 2_400 }).expect(200);
    expect(Number((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: state.sugar } })).averageUnitCostMinor)).toBe(2_400);
  });

  it('builds the monthly Excel file in Arabic for administrators only', async () => {
    const month = businessMonthOf(new Date());
    await get(`/api/admin/reports/monthly-workbook?month=${month}`, morningCookie).expect(403);
    await get('/api/admin/reports/monthly-workbook?month=2026-13', adminCookie).expect(400);
    const response = await get(`/api/admin/reports/monthly-workbook?month=${month}`, adminCookie)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(response.headers['content-disposition']).toContain(`CHRISTO-CAFE-${month}.xlsx`);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(response.body as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      'الملخص', 'الأيام', 'الأصناف', 'المصروفات', 'الورديات', 'الفواتير', 'المشتريات', 'المخزون',
    ]);
    const summary = workbook.getWorksheet('الملخص')!;
    expect(summary.views[0]?.rightToLeft).toBe(true);
    expect(summary.getCell('A4').value).toBe('إجمالي المبيعات');
    expect(summary.getCell('B4').value).toBe(230);
    const summaryValue = (label: string) => {
      for (let row = 4; row <= summary.rowCount; row += 1) {
        if (summary.getCell(`A${row}`).value === label) return Number(summary.getCell(`B${row}`).value);
      }
      throw new Error(`Summary row not found: ${label}`);
    };
    // Every sale counts in gross profit at its sold price, with or without a recorded cost.
    expect(summaryValue('مجمل الربح')).toBeCloseTo(230 - summaryValue('تكلفة البضاعة المباعة'), 2);
    expect(workbook.getWorksheet('الفواتير')!.rowCount).toBeGreaterThanOrEqual(7);
    const shifts = workbook.getWorksheet('الورديات')!;
    expect(shifts.getRow(5).getCell(11).value).toBe(135);
  });

  it('prints receipts straight to the receipt printer and opens the drawer once per sale', async () => {
    const printDirectory = mkdtempSync(join(tmpdir(), 'christo-cafe-print-test-'));
    process.env.CHRISTO_CAFE_PRINT_TO_DIR = printDirectory;
    const jobs = () => readdirSync(printDirectory).sort().map((name) => readFileSync(join(printDirectory, name)));
    const drawerKick = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
    // 576 dots wide (80 mm) x 1,500 rows: about 144 KB of JSON, above the default 100 KB body limit.
    const heightDots = 1_500;
    const rasterBase64 = Buffer.alloc(72 * heightDots, 0x0f).toString('base64');
    const image = { widthDots: 576, heightDots, rasterBase64 };
    try {
      const saleRow = await prisma.sale.findFirstOrThrow({ where: { shiftId: state.shift, userId: morning.id }, orderBy: { receiptNumber: 'asc' } });
      await post('/api/print/receipt', morningCookie).send({ saleId: saleRow.id, openDrawer: true, ...image }).expect(409);

      await get('/api/admin/printers', morningCookie).expect(403);
      const printers = await get('/api/admin/printers', adminCookie).expect(200);
      expect(printers.body).toEqual([expect.objectContaining({ name: 'Test receipt printer' })]);
      await patch('/api/admin/settings', morningCookie).send({ receiptPrinterName: 'Test receipt printer' }).expect(403);
      await patch('/api/admin/settings', adminCookie).send({ receiptPaperWidth: '72' }).expect(400);
      const saved = await patch('/api/admin/settings', adminCookie).send({ receiptPrinterName: 'Test receipt printer' }).expect(200);
      expect(saved.body).toMatchObject({ tableCount: 6, receiptPrinterName: 'Test receipt printer', receiptPaperWidth: '80', openDrawerOnSale: true, autoPrintReceipt: true });
      await patch('/api/admin/settings', adminCookie).send({ autoPrintReceipt: 'yes' }).expect(400);

      const first = await post('/api/print/receipt', morningCookie).send({ saleId: saleRow.id, openDrawer: true, ...image }).expect(200);
      expect(first.body).toEqual({ printed: true, drawerOpened: true });
      const reprint = await post('/api/print/receipt', morningCookie).send({ saleId: saleRow.id, openDrawer: true, ...image }).expect(200);
      expect(reprint.body).toEqual({ printed: true, drawerOpened: false });
      await post('/api/print/receipt', nightCookie).send({ saleId: saleRow.id, ...image }).expect(403);
      await post('/api/print/receipt', morningCookie).send({ saleId: randomUUID(), ...image }).expect(404);
      await post('/api/print/receipt', morningCookie).send({ saleId: saleRow.id, ...image, heightDots: heightDots + 1 }).expect(409);
      await post('/api/print/receipt', morningCookie).send({ saleId: saleRow.id, ...image, widthDots: 500 }).expect(400);

      const [firstJob, reprintJob] = jobs();
      expect(firstJob!.subarray(0, 2)).toEqual(Buffer.from([0x1b, 0x40]));
      // GS v 0 band header: 72 bytes per row, 128 rows.
      expect(firstJob!.subarray(2, 10)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00, 72, 0, 128, 0]));
      expect(firstJob!.includes(Buffer.from([0x1d, 0x56, 0x42]))).toBe(true);
      expect(firstJob!.includes(drawerKick)).toBe(true);
      expect(reprintJob!.includes(drawerKick)).toBe(false);
      expect(await prisma.auditEvent.count({ where: { action: 'CASH_DRAWER_OPENED', entityId: saleRow.id } })).toBe(1);
      expect(await prisma.auditEvent.count({ where: { action: 'RECEIPT_PRINTED', entityId: saleRow.id } })).toBe(1);

      // The drawer setting off: a new sale's first print does not open it.
      await patch('/api/admin/settings', adminCookie).send({ openDrawerOnSale: false }).expect(200);
      const other = await prisma.sale.findFirstOrThrow({ where: { shiftId: state.shift, userId: morning.id, NOT: { id: saleRow.id } } });
      expect((await post('/api/print/receipt', morningCookie).send({ saleId: other.id, openDrawer: true, ...image }).expect(200)).body).toEqual({ printed: true, drawerOpened: false });

      await post('/api/admin/print/test', morningCookie).send({ openDrawer: true, ...image }).expect(403);
      expect((await post('/api/admin/print/test', adminCookie).send({ openDrawer: true, ...image }).expect(200)).body).toEqual({ printed: true, drawerOpened: true });
      expect(jobs().at(-1)!.includes(drawerKick)).toBe(true);
      await patch('/api/admin/settings', adminCookie).send({ receiptPrinterName: null, openDrawerOnSale: true }).expect(200);
      expect((await get('/api/settings', morningCookie).expect(200)).body).toMatchObject({ receiptPrinterName: null });
    } finally {
      delete process.env.CHRISTO_CAFE_PRINT_TO_DIR;
      rmSync(printDirectory, { recursive: true, force: true });
    }
  });

  it('warns when the computer clock is earlier than the last recorded work', async () => {
    const fine = await get('/api/system/status', morningCookie).expect(200);
    expect(fine.body).toMatchObject({ clockWarning: false });
    await prisma.shift.update({ where: { id: state.shift }, data: { openedAt: new Date(Date.now() + 3 * 3600_000) } });
    const wrong = await get('/api/system/status', morningCookie).expect(200);
    expect(wrong.body).toMatchObject({ clockWarning: true, clockBehindMinutes: expect.any(Number) });
    expect(wrong.body.clockBehindMinutes).toBeGreaterThanOrEqual(170);
  });

  it('signs an administrator out after 10 minutes without activity, but not a cashier', async () => {
    const idleSince = new Date(Date.now() - 11 * 60_000);
    await prisma.session.updateMany({ where: { userId: { in: [admin.id, morning.id] } }, data: { lastSeenAt: idleSince } });
    await get('/api/auth/me', adminCookie).expect(401);
    await get('/api/auth/me', morningCookie).expect(200);
    adminCookie = await signIn(admin);
    await get('/api/auth/me', adminCookie).expect(200);
  });
});
