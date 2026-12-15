/**
 * V2 integration tests (isolated `<database>_test` database only): expenses, analytics
 * consistency, simplified inventory, suppliers & purchases, sales history and permissions.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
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
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_ORIGIN = 'http://localhost:5800';
type Account = { id: string; username: string; password: string };
const password = () => randomBytes(18).toString('base64url');

describe('CHRISTO CAFE V2 business features (integration, isolated test database)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  const admin: Account = { id: randomUUID(), username: 'v2-admin', password: password() };
  const morning: Account = { id: randomUUID(), username: 'morning-test', password: password() };
  const night: Account = { id: randomUUID(), username: 'night-test', password: password() };
  let adminCookie = '';
  let morningCookie = '';
  let nightCookie = '';

  const http = () => request(app.getHttpServer());
  const get = (path: string, cookie: string) => http().get(path).set('Cookie', cookie);
  const post = (path: string, cookie: string) => http().post(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie);
  const patch = (path: string, cookie: string) => http().patch(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie);
  const del = (path: string, cookie: string) => http().delete(path).set('Origin', WEB_ORIGIN).set('Cookie', cookie);

  async function signIn(account: Account): Promise<string> {
    const response = await http().post('/api/auth/login').set('Origin', WEB_ORIGIN)
      .send({ username: account.username, password: account.password }).expect(200);
    const cookie = [response.headers['set-cookie']].flat().find((value) => value?.startsWith('cafe_session='));
    if (!cookie) throw new Error('No session cookie was issued');
    return cookie.split(';')[0]!;
  }

  // Shared state built up through the ordered scenario below.
  const state: Record<string, string> = {};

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
      [admin, 'ADMIN', 'V2 Administrator'],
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

  it('keeps every V2 administrator feature away from cashier accounts', async () => {
    for (const path of [
      '/api/admin/expenses', '/api/admin/expenses/categories', '/api/reports/analytics?from=2026-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z',
      '/api/admin/inventory/history', '/api/admin/suppliers', '/api/admin/purchases',
    ]) {
      await get(path, morningCookie).expect(403);
    }
    await post('/api/admin/expenses', morningCookie).send({ amountMinor: 100, description: 'x' }).expect(403);
    await post('/api/admin/expenses/categories', morningCookie).send({ name: 'x' }).expect(403);
    await post('/api/admin/inventory/items', morningCookie).send({ name: 'x', unit: 'g' }).expect(403);
    await post('/api/admin/inventory/stock-movements', morningCookie)
      .send({ inventoryItemId: randomUUID(), type: 'STOCK_IN', quantity: '1' }).expect(403);
  });

  it('manages expense categories', async () => {
    const utilities = await post('/api/admin/expenses/categories', adminCookie).send({ name: 'Utilities' }).expect(201);
    state.utilities = utilities.body.id;
    await post('/api/admin/expenses/categories', adminCookie).send({ name: 'utilities' }).expect(409);
    const cleaning = await post('/api/admin/expenses/categories', adminCookie).send({ name: 'Cleaning' }).expect(201);
    await patch(`/api/admin/expenses/categories/${cleaning.body.id}`, adminCookie).send({ active: false }).expect(200);
    const list = await get('/api/admin/expenses/categories', adminCookie).expect(200);
    expect(list.body.map((category: { name: string }) => category.name)).toEqual(['Utilities', 'Cleaning']);
  });

  it('creates stock items and records stock in, stock out and adjustments with weighted average cost', async () => {
    const milk = await post('/api/admin/inventory/items', adminCookie).send({
      name: 'Milk', category: 'Dairy', unit: 'L', quantity: '10', unitCostMinor: 3_000, reorderThreshold: '3', notes: 'Full cream',
    }).expect(201);
    state.milk = milk.body.id;
    await post('/api/admin/inventory/items', adminCookie).send({ name: 'milk', unit: 'L' }).expect(409);

    await post('/api/admin/inventory/stock-movements', adminCookie)
      .send({ inventoryItemId: state.milk, type: 'STOCK_IN', quantity: '5', unitCostMinor: 4_500, notes: 'Top-up' }).expect(201);
    await post('/api/admin/inventory/stock-movements', adminCookie)
      .send({ inventoryItemId: state.milk, type: 'STOCK_OUT', quantity: '2', notes: 'Spoiled' }).expect(201);
    await post('/api/admin/inventory/stock-movements', adminCookie)
      .send({ inventoryItemId: state.milk, type: 'STOCK_OUT', quantity: '100' }).expect(400);
    const adjusted = await post('/api/admin/inventory/stock-movements', adminCookie)
      .send({ inventoryItemId: state.milk, type: 'ADJUSTMENT', quantity: '12', notes: 'Weekly count' }).expect(201);
    expect(Number(adjusted.body.movement.quantityDelta)).toBe(-1);

    const items = await get('/api/admin/inventory', adminCookie).expect(200);
    const item = items.body.find((candidate: { id: string }) => candidate.id === state.milk);
    expect(item).toMatchObject({ category: 'Dairy', notes: 'Full cream', status: 'OK', totalValueMinor: 12 * 3_500 });
    expect(Number(item.averageUnitCostMinor)).toBe(3_500);
    expect(Number(item.quantityOnHand)).toBe(12);

    const history = await get(`/api/admin/inventory/history?itemId=${state.milk}`, adminCookie).expect(200);
    expect(history.body.records.map((movement: { source: string }) => movement.source))
      .toEqual(['ADJUSTMENT', 'STOCK_OUT', 'STOCK_IN', 'STOCK_IN']);
    const stockOut = await get('/api/admin/inventory/history?type=STOCK_OUT', adminCookie).expect(200);
    expect(stockOut.body.pagination.total).toBe(1);
    expect(stockOut.body.records[0]).toMatchObject({ reason: 'Spoiled', valueMinor: 2 * 3_500 });

    await patch(`/api/admin/inventory/${state.milk}`, adminCookie).send({ category: 'Dairy & milk' }).expect(200);
  });

  it('sells through a morning shift with costed and uncosted products', async () => {
    const category = await post('/api/admin/categories', adminCookie).send({ name: 'Coffee' }).expect(201);
    const latte = await post('/api/admin/products', adminCookie).send({
      name: 'Latte', categoryId: category.body.id, basePriceMinor: 5_000, recipe: [{ inventoryItemId: state.milk, quantity: '0.2' }],
    }).expect(201);
    const water = await post('/api/admin/products', adminCookie).send({ name: 'Water bottle', basePriceMinor: 1_000 }).expect(201);
    state.latte = latte.body.id;
    state.water = water.body.id;

    state.shift = randomUUID();
    await post('/api/sync', morningCookie).send({ events: [{
      eventId: randomUUID(), actorId: morning.id, type: 'SHIFT_OPEN', occurredAt: new Date().toISOString(),
      payload: { id: state.shift, openingCashMinor: 20_000 },
    }] }).expect(201);
    const sales = await post('/api/sync', morningCookie).send({ events: [
      {
        eventId: randomUUID(), actorId: morning.id, type: 'SALE', occurredAt: new Date().toISOString(),
        payload: { id: randomUUID(), shiftId: state.shift, orderType: 'DINE_IN', paymentMethod: 'CASH',
          lines: [{ productId: state.latte, quantity: '2', cachedUnitPriceMinor: 5_000 }] },
      },
      {
        eventId: randomUUID(), actorId: morning.id, type: 'SALE', occurredAt: new Date().toISOString(),
        payload: { id: randomUUID(), shiftId: state.shift, orderType: 'TAKEAWAY', paymentMethod: 'INSTAPAY',
          lines: [{ productId: state.water, quantity: '1', cachedUnitPriceMinor: 1_000 }] },
      },
    ] }).expect(201);
    expect(sales.body.results.map((result: { status: string }) => result.status)).toEqual(['SYNCED', 'SYNCED']);
    // A product without recipe or stock link has UNKNOWN cost (null), never zero.
    const waterLine = await prisma.saleLine.findFirst({ where: { productId: state.water } });
    expect(waterLine?.lineCostMinor).toBeNull();
    const latteLine = await prisma.saleLine.findFirst({ where: { productId: state.latte } });
    expect(Number(latteLine?.lineCostMinor)).toBe(1_400);
  });

  it('records, edits and soft-deletes expenses with validation and an audit trail', async () => {
    await post('/api/admin/expenses', adminCookie).send({ amountMinor: 0, description: 'Zero' }).expect(400);
    await post('/api/admin/expenses', adminCookie).send({ amountMinor: 100, description: '   ' }).expect(400);
    await post('/api/admin/expenses', adminCookie).send({ amountMinor: 100, description: 'x', categoryId: randomUUID() }).expect(400);

    const bill = await post('/api/admin/expenses', adminCookie).send({
      amountMinor: 2_500, description: 'فاتورة كهرباء — electricity bill', categoryId: state.utilities, paymentMethod: 'CASH',
    }).expect(201);
    // Linked to the open shift automatically.
    expect(bill.body).toMatchObject({ shiftId: state.shift, category: { name: 'Utilities' }, user: { displayName: 'V2 Administrator' } });

    const mistake = await post('/api/admin/expenses', adminCookie).send({ amountMinor: 1_000, description: 'Taxi' }).expect(201);
    await patch(`/api/admin/expenses/${mistake.body.id}`, adminCookie).send({ amountMinor: 1_500 }).expect(200);
    await del(`/api/admin/expenses/${mistake.body.id}`, adminCookie).send({}).expect(400);
    await del(`/api/admin/expenses/${mistake.body.id}`, adminCookie).send({ reason: 'Entered twice' }).expect(200);
    await del(`/api/admin/expenses/${mistake.body.id}`, adminCookie).send({ reason: 'again' }).expect(409);
    await patch(`/api/admin/expenses/${mistake.body.id}`, adminCookie).send({ amountMinor: 1 }).expect(409);

    const list = await get('/api/admin/expenses', adminCookie).expect(200);
    expect(list.body.totals).toEqual({ count: 1, amountMinor: 2_500 });
    const withDeleted = await get('/api/admin/expenses?includeDeleted=true', adminCookie).expect(200);
    expect(withDeleted.body.pagination.total).toBe(2);
    const search = await get(`/api/admin/expenses?search=${encodeURIComponent('كهرباء')}`, adminCookie).expect(200);
    expect(search.body.records).toHaveLength(1);
    const byCategory = await get(`/api/admin/expenses?categoryId=${state.utilities}&shiftId=${state.shift}`, adminCookie).expect(200);
    expect(byCategory.body.totals.amountMinor).toBe(2_500);

    const detail = await get(`/api/admin/expenses/${mistake.body.id}`, adminCookie).expect(200);
    expect(detail.body.deleteReason).toBe('Entered twice');
    expect(detail.body.history.map((event: { action: string }) => event.action))
      .toEqual(['EXPENSE_CREATED', 'EXPENSE_UPDATED', 'EXPENSE_DELETED']);
    // The deleted row still exists (soft delete).
    expect(await prisma.expense.count()).toBe(2);
  });

  it('receives a supplier purchase that updates stock and is never counted as an expense', async () => {
    const supplier = await post('/api/admin/suppliers', adminCookie).send({
      name: 'Delta Dairy', phone: '01000000000', suppliedItems: 'Ice Cream, Milk, Cups',
    }).expect(201);
    state.supplier = supplier.body.id;
    await post('/api/admin/suppliers', adminCookie).send({ name: 'Other Supplier' }).expect(201);
    await post('/api/admin/purchases', adminCookie).send({
      supplierId: state.supplier, reference: 'INV-77', notes: 'Morning delivery', receivedAt: new Date().toISOString(),
      lines: [{ inventoryItemId: state.milk, quantity: '10', unitCostMinor: 3_000 }],
    }).expect(201);

    for (const term of ['ice cream', 'INV-77', '0100', 'milk']) {
      const found = await get(`/api/admin/suppliers?search=${encodeURIComponent(term)}`, adminCookie).expect(200);
      expect(found.body.map((row: { name: string }) => row.name)).toEqual(['Delta Dairy']);
    }
    const detail = await get(`/api/admin/suppliers/${state.supplier}`, adminCookie).expect(200);
    expect(detail.body).toMatchObject({ totalPurchasedMinor: 30_000, purchasedMaterials: ['Milk'] });
    const purchases = await get('/api/admin/purchases?search=milk', adminCookie).expect(200);
    expect(purchases.body).toHaveLength(1);
    expect(purchases.body[0]).toMatchObject({ reference: 'INV-77', notes: 'Morning delivery', totalMinor: 30_000 });
    await patch(`/api/admin/suppliers/${state.supplier}`, adminCookie).send({ phone: '01111111111' }).expect(200);

    const expenses = await get('/api/admin/expenses', adminCookie).expect(200);
    expect(expenses.body.totals.amountMinor).toBe(2_500);
    const items = await get('/api/admin/inventory', adminCookie).expect(200);
    expect(Number(items.body.find((item: { id: string }) => item.id === state.milk).quantityOnHand)).toBe(12 - 0.4 + 10);
  });

  it('reports the same figures on the shift summary, analytics and shift list', async () => {
    const revenue = 11_000;
    const costedRevenue = 10_000;
    const cogs = 1_400;
    // V3 rule: every sale counts at its sold price; the uncosted water bottle costs 0.
    const grossProfit = revenue - cogs;
    const expenses = 2_500;

    const shift = await get('/api/shifts/current/summary', adminCookie).expect(200);
    expect(shift.body).toMatchObject({ id: state.shift, type: 'MORNING' });
    expect(shift.body.finance).toMatchObject({
      salesCount: 2, revenueMinor: revenue, costedRevenueMinor: costedRevenue, uncostedRevenueMinor: 1_000,
      cogsMinor: cogs, grossProfitMinor: grossProfit, expensesMinor: expenses, expensesCount: 1,
      netOperatingMinor: grossProfit - expenses, costComplete: false, averageOrderMinor: 5_500, purchasesMinor: 30_000,
    });
    const kinds = shift.body.activity.map((entry: { kind: string; direction: string }) => `${entry.kind}:${entry.direction}`);
    expect(kinds).toEqual(expect.arrayContaining(['SHIFT_OPENED:EVENT', 'SALE:IN', 'EXPENSE:OUT', 'STOCK_PURCHASE:STOCK']));
    expect(shift.body.receipts).toHaveLength(2);

    const cashierView = await get(`/api/shifts/${state.shift}/summary`, morningCookie).expect(200);
    expect(cashierView.body.finance).toEqual({ salesCount: 2, revenueMinor: revenue, averageOrderMinor: 5_500 });
    // V3: the cashier sees the shift's expenses (they change the expected drawer) but never stock purchases.
    expect(cashierView.body.activity.some((entry: { kind: string }) => entry.kind === 'STOCK_PURCHASE')).toBe(false);
    expect(cashierView.body.cash).toMatchObject({ expectedCashAfterExpensesMinor: expect.any(Number), expectedInstapayMinor: expect.any(Number) });
    await get(`/api/shifts/${state.shift}/summary`, nightCookie).expect(403);

    const from = new Date(Date.now() - 24 * 3600_000).toISOString();
    const to = new Date(Date.now() + 3600_000).toISOString();
    const analytics = await get(`/api/reports/analytics?from=${from}&to=${to}`, adminCookie).expect(200);
    expect(analytics.body.summary).toMatchObject({
      salesCount: 2, revenueMinor: revenue, cogsMinor: cogs, grossProfitMinor: grossProfit,
      expensesMinor: expenses, netOperatingMinor: grossProfit - expenses, grossMarginPercent: 87.3,
      // Opening stock 30,000 + stock-in 22,500 + purchase 30,000 — shown, never subtracted from profit.
      purchasesMinor: 82_500,
    });
    expect(analytics.body.byPayment).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: 'CASH', revenueMinor: 10_000, orders: 1 }),
      expect.objectContaining({ method: 'INSTAPAY', revenueMinor: 1_000, orders: 1 }),
    ]));
    const latte = analytics.body.products.find((row: { productId: string }) => row.productId === state.latte);
    const water = analytics.body.products.find((row: { productId: string }) => row.productId === state.water);
    expect(latte).toMatchObject({ revenueMinor: 10_000, grossProfitMinor: 8_600, grossMarginPercent: 86, costComplete: true, categoryName: 'Coffee' });
    expect(water).toMatchObject({ revenueMinor: 1_000, grossProfitMinor: 1_000, grossMarginPercent: 100, costComplete: false, categoryName: null });
    expect(analytics.body.categories.map((row: { name: string }) => row.name)).toEqual(['Coffee', 'Uncategorized']);
    expect(analytics.body.rankings.missingCostProducts).toEqual([expect.objectContaining({ name: 'Water bottle' })]);
    expect(analytics.body.shiftTypes.find((row: { type: string }) => row.type === 'MORNING')).toMatchObject({ shifts: 1, revenueMinor: revenue });
    expect(analytics.body.expensesByCategory).toEqual([expect.objectContaining({ name: 'Utilities', amountMinor: 2_500, sharePercent: 100 })]);
    expect(analytics.body.inventoryConsumption).toEqual([expect.objectContaining({ name: 'Milk', quantity: 0.4, valueMinor: 1_400 })]);
    expect(analytics.body.insights.map((insight: { text: string }) => insight.text).join(' '))
      .toContain('Gross margin is 87.3%');

    const instapay = await get(`/api/reports/analytics?from=${from}&to=${to}&paymentMethod=INSTAPAY`, adminCookie).expect(200);
    expect(instapay.body.summary).toMatchObject({ revenueMinor: 1_000, salesCount: 1 });
    const uncategorized = await get(`/api/reports/analytics?from=${from}&to=${to}&categoryId=none`, adminCookie).expect(200);
    expect(uncategorized.body.summary.revenueMinor).toBe(1_000);

    const earlierFrom = new Date(Date.now() - 48 * 3600_000).toISOString();
    const compared = await get(`/api/reports/analytics?from=${from}&to=${to}&compareFrom=${earlierFrom}&compareTo=${from}`, adminCookie).expect(200);
    expect(compared.body.comparison.change.revenueMinor).toEqual({ absolute: revenue, percent: null });
    await get(`/api/reports/analytics?from=${to}&to=${from}`, adminCookie).expect(400);

    const shifts = await get('/api/shifts', adminCookie).expect(200);
    expect(shifts.body[0]).toMatchObject({
      id: state.shift, type: 'MORNING', salesTotalMinor: revenue, grossProfitMinor: grossProfit,
      expensesMinor: expenses, netOperatingMinor: grossProfit - expenses,
    });
    const cashierShifts = await get('/api/shifts', morningCookie).expect(200);
    expect(cashierShifts.body[0]).not.toHaveProperty('grossProfitMinor');
    expect(cashierShifts.body[0]).not.toHaveProperty('expensesMinor');
  });

  it('searches, filters and pages sales history', async () => {
    const byProduct = await get('/api/sales/history?search=latte', adminCookie).expect(200);
    expect(byProduct.body.records).toHaveLength(1);
    const byReceipt = await get('/api/sales/history?search=%232', adminCookie).expect(200);
    expect(byReceipt.body.records.map((sale: { receiptNumber: number }) => sale.receiptNumber)).toEqual([2]);
    const byCashier = await get('/api/sales/history?search=morning', adminCookie).expect(200);
    expect(byCashier.body.pagination.total).toBe(2);
    const byPayment = await get('/api/sales/history?paymentMethod=INSTAPAY', adminCookie).expect(200);
    expect(byPayment.body.totals).toEqual({ count: 1, amountMinor: 1_000 });
    const paged = await get('/api/sales/history?pageSize=1&page=2', adminCookie).expect(200);
    expect(paged.body).toMatchObject({ pagination: { page: 2, pageSize: 1, total: 2 } });
    expect(paged.body.records).toHaveLength(1);
    const cashier = await get('/api/sales/history', morningCookie).expect(200);
    expect(cashier.body.records[0]).not.toHaveProperty('costMinor');
    const other = await get('/api/sales/history', nightCookie).expect(200);
    expect(other.body.pagination.total).toBe(0);
  });
});
