/**
 * Integration tests: the real Nest application, HTTP pipeline and PostgreSQL,
 * using the isolated `<database>_test` database (see test/test-database.cjs).
 * Every run starts from empty tables and creates its own accounts with random
 * passwords; the business database is never touched.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcrypt';
import request from 'supertest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { testDatabaseUrl } = require('./test-database.cjs') as { testDatabaseUrl: () => string };

process.env.DATABASE_URL = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.SESSION_TTL_HOURS = '12';

// Imported after DATABASE_URL points at the test database.
/* eslint-disable @typescript-eslint/no-require-imports */
const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
const { configureApp } = require('../src/app.setup') as typeof import('../src/app.setup');
const { PrismaService } = require('../src/prisma/prisma.service') as typeof import('../src/prisma/prisma.service');
const { SHIFT_BACKUP_RUNNER } = require('../src/business/business.service') as typeof import('../src/business/business.service');
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_ORIGIN = 'http://localhost:5800';

type Account = { id: string; username: string; password: string };

const password = () => randomBytes(18).toString('base64url');

describe('CHRISTO CAFE API (integration, isolated test database)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  const backupRunner = jest.fn().mockResolvedValue(undefined);
  const admin: Account = { id: randomUUID(), username: 'test-admin', password: password() };
  const cashier: Account = { id: randomUUID(), username: 'test-cashier', password: password() };
  const inactive: Account = { id: randomUUID(), username: 'test-inactive', password: password() };

  const http = () => request(app.getHttpServer());
  const post = (path: string) => http().post(path).set('Origin', WEB_ORIGIN);
  const patch = (path: string) => http().patch(path).set('Origin', WEB_ORIGIN);

  async function signIn(account: Account): Promise<string> {
    const response = await post('/api/auth/login')
      .send({ username: account.username, password: account.password })
      .expect(200);
    const cookie = [response.headers['set-cookie']].flat().find((value) => value?.startsWith('cafe_session='));
    if (!cookie) throw new Error('No session cookie was issued');
    return cookie.split(';')[0]!;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SHIFT_BACKUP_RUNNER)
      .useValue(backupRunner)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, WEB_ORIGIN);
    await app.init();
    prisma = app.get(PrismaService);

    const database = (await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`)[0]!.name;
    if (!database.endsWith('_test')) throw new Error(`Refusing to modify non-test database ${database}`);
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map(({ tablename }) => `"${tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );

    for (const [account, role, active, displayName] of [
      [admin, 'ADMIN', true, 'Test Administrator'],
      [cashier, 'CASHIER', true, 'Test Cashier'],
      [inactive, 'CASHIER', false, 'Inactive Cashier'],
    ] as const) {
      await prisma.user.create({
        data: {
          id: account.id,
          username: account.username,
          displayName,
          role,
          active,
          passwordHash: await hash(account.password, 4),
        },
      });
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('health', () => {
    it('reports the API and database as available without signing in', async () => {
      const response = await http().get('/api/health').expect(200);
      expect(response.body).toMatchObject({ status: 'ok', database: 'ok' });
    });

    it('does not send HTTPS-only headers for the local HTTP installation', async () => {
      const response = await http().get('/api/health');
      expect(response.headers['strict-transport-security']).toBeUndefined();
      expect(response.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    });
  });

  describe('sign-in', () => {
    it('signs in an existing account and issues an HttpOnly, SameSite=Strict session cookie', async () => {
      const response = await post('/api/auth/login')
        .send({ username: admin.username, password: admin.password })
        .expect(200);
      expect(response.body.user).toEqual({
        id: admin.id,
        username: admin.username,
        displayName: 'Test Administrator',
        role: 'ADMIN',
        active: true,
      });
      expect(JSON.stringify(response.body)).not.toContain('passwordHash');
      const cookie = [response.headers['set-cookie']].flat().join(';');
      expect(cookie).toMatch(/cafe_session=[\w-]{43}/);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(new Date(response.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 11 * 3600_000);
    });

    it('ignores username case and surrounding spaces', async () => {
      await post('/api/auth/login')
        .send({ username: `  ${cashier.username.toUpperCase()} `, password: cashier.password })
        .expect(200);
    });

    it('accepts the page when it is opened as 127.0.0.1 instead of localhost', async () => {
      await http().post('/api/auth/login').set('Origin', 'http://127.0.0.1:5800')
        .send({ username: cashier.username, password: cashier.password })
        .expect(200);
    });

    it.each([
      ['a wrong password', () => ({ username: admin.username, password: 'not-the-password' })],
      ['an unknown username', () => ({ username: 'nobody-here', password: 'whatever-password' })],
      ['a deactivated account', () => ({ username: inactive.username, password: inactive.password })],
    ])('rejects %s with one clear message', async (_case, body) => {
      const response = await post('/api/auth/login').send(body()).expect(401);
      expect(response.body.message).toBe('Username or password is incorrect');
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('rejects an incomplete form with a validation error', async () => {
      const response = await post('/api/auth/login').send({ username: '' }).expect(400);
      expect(response.body.message).toBe('Request validation failed');
    });

    it('rejects sign-in from a page that is not CHRISTO CAFE', async () => {
      const response = await http().post('/api/auth/login').set('Origin', 'https://example.com')
        .send({ username: admin.username, password: admin.password })
        .expect(401);
      expect(response.body.message).toBe('Request origin was not accepted');
    });

    it('locks an account name after repeated failures from the same computer', async () => {
      const target = { username: 'lockout-check', password: 'wrong-password' };
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        await post('/api/auth/login').send(target).expect(401);
      }
      await post('/api/auth/login').send(target).expect(429);
    });
  });

  describe('sessions', () => {
    it('restores the signed-in user from the session cookie (browser refresh)', async () => {
      const cookie = await signIn(cashier);
      const response = await http().get('/api/auth/me').set('Cookie', cookie).expect(200);
      expect(response.body).toMatchObject({ id: cashier.id, role: 'CASHIER' });
    });

    it('requires a session for protected endpoints', async () => {
      await http().get('/api/auth/me').expect(401);
      await http().get('/api/catalog').expect(401);
      await http().get('/api/auth/me').set('Cookie', 'cafe_session=forged-token-that-is-long-enough-000000').expect(401);
    });

    it('ends the session on logout', async () => {
      const cookie = await signIn(cashier);
      await post('/api/auth/logout').set('Cookie', cookie).expect(204);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
    });

    it('rejects and removes an expired session', async () => {
      const cookie = await signIn(cashier);
      const tokenHash = createHash('sha256').update(cookie.slice('cafe_session='.length)).digest('hex');
      await prisma.session.update({ where: { tokenHash }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const response = await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      expect(response.body.message).toBe('Your session has expired');
      expect(await prisma.session.findUnique({ where: { tokenHash } })).toBeNull();
    });
  });

  describe('roles', () => {
    it('keeps administrator pages away from cashiers', async () => {
      const cookie = await signIn(cashier);
      const response = await http().get('/api/admin/users').set('Cookie', cookie).expect(403);
      expect(response.body.message).toBe('You do not have permission to perform this action');
    });

    it('lets administrators list users without exposing password hashes', async () => {
      const cookie = await signIn(admin);
      const response = await http().get('/api/admin/users').set('Cookie', cookie).expect(200);
      expect(response.body.map((user: { username: string }) => user.username).sort())
        .toEqual([admin.username, cashier.username, inactive.username].sort());
      expect(JSON.stringify(response.body)).not.toContain('passwordHash');
    });

    it('signs a user out everywhere when an administrator deactivates the account', async () => {
      const temporary: Account = { id: randomUUID(), username: 'test-temporary', password: password() };
      const adminCookie = await signIn(admin);
      await post('/api/admin/users').set('Cookie', adminCookie).send({
        username: temporary.username,
        displayName: 'Temporary Cashier',
        password: temporary.password,
        role: 'CASHIER',
      }).expect(201).then((response) => { temporary.id = response.body.id; });
      const cookie = await signIn(temporary);

      await patch(`/api/admin/users/${temporary.id}/active`).set('Cookie', adminCookie)
        .send({ active: 'no' }).expect(400);
      await patch(`/api/admin/users/${temporary.id}/active`).set('Cookie', adminCookie)
        .send({ active: false }).expect(200);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      await post('/api/auth/login').send({ username: temporary.username, password: temporary.password }).expect(401);
    });

    it('does not let the last active administrator lose access', async () => {
      const cookie = await signIn(admin);
      await patch(`/api/admin/users/${admin.id}/active`).set('Cookie', cookie).send({ active: false }).expect(400);
      await patch(`/api/admin/users/${admin.id}`).set('Cookie', cookie).send({ role: 'CASHIER' }).expect(400);
    });
  });

  describe('business workflow', () => {
    it('runs a shift: products, opening, sale, report, rejected legacy return and closing', async () => {
      const adminCookie = await signIn(admin);
      const cashierCookie = await signIn(cashier);

      const category = await post('/api/admin/categories').set('Cookie', adminCookie)
        .send({ name: 'Hot drinks' }).expect(201);
      await post('/api/admin/categories').set('Cookie', adminCookie).send({ name: '   ' }).expect(400);

      const beans = await post('/api/admin/inventory').set('Cookie', adminCookie).send({
        name: 'Coffee beans', unit: 'g', reorderThreshold: '500', conversions: [{ name: 'kg', factorToBase: '1000' }],
      }).expect(201);
      const items = await http().get('/api/admin/inventory').set('Cookie', adminCookie).expect(200);
      const kilogram = items.body.find((item: { id: string }) => item.id === beans.body.id)
        .units.find((unit: { name: string }) => unit.name === 'kg');
      const supplier = await post('/api/admin/suppliers').set('Cookie', adminCookie)
        .send({ name: 'Bean Supplier' }).expect(201);
      await post('/api/admin/purchases').set('Cookie', adminCookie).send({
        supplierId: supplier.body.id,
        receivedAt: new Date().toISOString(),
        lines: [{ inventoryItemId: beans.body.id, quantity: '2', unitCostMinor: 40_000, unitId: kilogram.id }],
      }).expect(201);

      const product = await post('/api/admin/products').set('Cookie', adminCookie).send({
        name: 'Espresso',
        categoryId: category.body.id,
        basePriceMinor: 4_500,
        options: [{ name: 'Double', priceAdjustmentMinor: 2_000 }],
        recipe: [{ inventoryItemId: beans.body.id, quantity: '18' }],
      }).expect(201);
      await post('/api/admin/products').set('Cookie', cashierCookie)
        .send({ name: 'Not allowed', basePriceMinor: 1 }).expect(403);

      const catalog = await http().get('/api/catalog').set('Cookie', cashierCookie).expect(200);
      const espresso = catalog.body.find((item: { id: string }) => item.id === product.body.id);
      expect(espresso).toMatchObject({ name: 'Espresso', basePriceMinor: 4_500 });

      const shiftId = randomUUID();
      const opened = await post('/api/sync').set('Cookie', cashierCookie).send({ events: [{
        eventId: randomUUID(), actorId: cashier.id, type: 'SHIFT_OPEN', occurredAt: new Date().toISOString(),
        payload: { id: shiftId, openingCashMinor: 50_000 },
      }] }).expect(201);
      expect(opened.body.results[0].status).toBe('SYNCED');
      expect(backupRunner).toHaveBeenCalledWith('SHIFT_OPEN', shiftId);

      const current = await http().get('/api/shifts/current').set('Cookie', cashierCookie).expect(200);
      expect(current.body).toMatchObject({ id: shiftId, openedBy: cashier.id, openingCashMinor: 50_000 });

      const saleId = randomUUID();
      const sale = await post('/api/sync').set('Cookie', cashierCookie).send({ events: [{
        eventId: randomUUID(), actorId: cashier.id, type: 'SALE', occurredAt: new Date().toISOString(),
        payload: {
          id: saleId, shiftId, orderType: 'DINE_IN', paymentMethod: 'CASH', customerName: 'Table 4',
          lines: [{ productId: product.body.id, quantity: '2', cachedUnitPriceMinor: 4_500 }],
        },
      }] }).expect(201);
      expect(sale.body.results[0]).toMatchObject({ status: 'SYNCED', receiptNumber: 1 });

      // V3: the charged price is always recorded (price differences are audited, see v3 tests);
      // a sale is refused only when it cannot be recorded at all, e.g. an unknown product.
      const unknownProduct = await post('/api/sync').set('Cookie', cashierCookie).send({ events: [{
        eventId: randomUUID(), actorId: cashier.id, type: 'SALE', occurredAt: new Date().toISOString(),
        payload: {
          id: randomUUID(), shiftId, orderType: 'TAKEAWAY', paymentMethod: 'CASH',
          lines: [{ productId: randomUUID(), quantity: '1', cachedUnitPriceMinor: 1 }],
        },
      }] }).expect(201);
      expect(unknownProduct.body.results[0]).toMatchObject({ status: 'CONFLICT', message: 'A product in this sale was not found' });

      const sales = await http().get(`/api/sales?shiftId=${shiftId}`).set('Cookie', cashierCookie).expect(200);
      expect(sales.body).toHaveLength(1);
      expect(sales.body[0]).toMatchObject({ id: saleId, totalMinor: 9_000, customerName: 'Table 4' });
      expect(sales.body[0]).not.toHaveProperty('costMinor');

      const inventory = await http().get('/api/admin/inventory').set('Cookie', adminCookie).expect(200);
      expect(Number(inventory.body.find((item: { id: string }) => item.id === beans.body.id).quantityOnHand))
        .toBe(2_000 - 36);

      const returnId = randomUUID();
      const returned = await post('/api/sync').set('Cookie', cashierCookie).send({ events: [{
        eventId: randomUUID(), actorId: cashier.id, type: 'RETURN', occurredAt: new Date().toISOString(),
        payload: {
          id: returnId, amountMinor: 4_500, returnedQuantity: '1', reason: 'Spilled',
          saleId, saleLineId: sales.body[0].lines[0].id, productId: product.body.id, shiftId,
        },
      }] }).expect(201);
      // V2: returns were removed. A return still queued on a device is answered with a conflict.
      expect(returned.body.results[0]).toMatchObject({ status: 'CONFLICT', message: expect.stringContaining('no longer recorded') });
      expect(await prisma.returnRecord.count()).toBe(0);

      const report = await http().get(`/api/shifts/${shiftId}/report`).set('Cookie', adminCookie).expect(200);
      expect(report.body).toMatchObject({
        salesCount: 1, grossRevenueMinor: 9_000, expensesCount: 0, expensesMinor: 0, openingCashMinor: 50_000,
      });
      expect(report.body).not.toHaveProperty('returnsCount');
      expect(report.body.grossProfitMinor).toBe(9_000 - 36 * 40);

      const overview = await http().get('/api/reports/overview').set('Cookie', adminCookie).expect(200);
      expect(overview.body.currentShift).toMatchObject({ salesCount: 1, salesTotalMinor: 9_000 });

      await http().get('/api/admin/returns').set('Cookie', adminCookie).expect(404);
      await http().get('/api/returns').set('Cookie', cashierCookie).expect(404);

      await http().get('/api/admin/inventory/movements?itemId=not-a-uuid').set('Cookie', adminCookie).expect(400);
      const movements = await http().get(`/api/admin/inventory/movements?itemId=${beans.body.id}`)
        .set('Cookie', adminCookie).expect(200);
      expect(movements.body.map((movement: { source: string }) => movement.source).sort()).toEqual(['PURCHASE', 'SALE']);

      const closed = await post('/api/sync').set('Cookie', cashierCookie).send({ events: [{
        eventId: randomUUID(), actorId: cashier.id, type: 'SHIFT_CLOSE', occurredAt: new Date().toISOString(),
        payload: { id: shiftId, note: 'Drawer counted' },
      }] }).expect(201);
      expect(closed.body.results[0].status).toBe('SYNCED');
      await http().get('/api/shifts/current').set('Cookie', cashierCookie).expect(200)
        .then((response) => expect(response.body).toEqual({}));

      const audit = await http().get('/api/admin/audit').set('Cookie', adminCookie).expect(200);
      expect(audit.body.map((event: { action: string }) => event.action)).toEqual(expect.arrayContaining([
        'SHIFT_OPENED', 'SALE_COMPLETED', 'SHIFT_CLOSED', 'PURCHASE_RECEIVED',
      ]));
      expect(audit.body.map((event: { action: string }) => event.action)).not.toContain('RETURN_RECORDED');
    });
  });
});
