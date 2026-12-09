import { Prisma } from '@prisma/client';
import { syncEventSchema } from '@christo-cafe/contracts';
import { BusinessService } from './business.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';

describe('BusinessService.getSales', () => {
  const user: AuthenticatedUser = {
    id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
    username: 'cashier',
    displayName: 'Cashier',
    role: 'CASHIER',
    active: true,
  };
  const sale = {
    id: 'd2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
    userId: user.id,
    costMinor: '125.5',
    paymentMethod: 'INSTAPAY',
    customerName: 'Ahmed',
    lines: [{ id: 'line-id', lineCostMinor: '125.5', lineTotalMinor: 200 }],
  };

  it('limits cashier sales to their account and omits inventory cost details', async () => {
    const findMany = jest.fn().mockResolvedValue([sale]);
    const service = new BusinessService({
      sale: { findMany },
    } as unknown as PrismaService);

    const result = await service.getSales(user);

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: user.id }),
    }));
    expect(result).toEqual([{
      id: sale.id,
      userId: user.id,
      paymentMethod: 'INSTAPAY',
      customerName: 'Ahmed',
      lines: [{ id: 'line-id', lineTotalMinor: 200 }],
    }]);
  });

  it('defaults the payment method for older queued sale events', () => {
    const parsed = syncEventSchema.parse({
      eventId: '4bf5cb72-b665-4269-a4e8-a4b006e8777f',
      actorId: user.id,
      type: 'SALE',
      occurredAt: '2026-10-24T10:00:00.000Z',
      payload: {
        id: 'b55526ca-718b-4d40-b2f4-dfac92590ac0',
        shiftId: '42c6a9c5-67f1-4aeb-98d7-11704da2544e',
        orderType: 'DINE_IN',
        lines: [{ productId: 'f76dd93c-f12b-457b-b8e3-bfa59d450503', quantity: '1', cachedUnitPriceMinor: 100 }],
      },
    });

    expect(parsed.type === 'SALE' && parsed.payload.paymentMethod).toBeUndefined();
  });

  describe('BusinessService admin returns and reset safeguards', () => {
    const admin: AuthenticatedUser = {
      id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
      username: 'admin',
      displayName: 'Admin',
      role: 'ADMIN',
      active: true,
    };

    it('applies combined filters while calculating totals across all matching records', async () => {
      const records = [{
        id: 'return-1',
        amountMinor: 250,
        occurredAt: new Date('2026-10-24T08:30:00.000Z'),
        user: { id: admin.id, displayName: 'Admin', username: 'admin' },
        product: { id: 'product-1', name: 'Latte' },
        sale: { id: 'sale-1', receiptNumber: 14, occurredAt: new Date(), totalMinor: 1000 },
        shift: { id: 'shift-1', shiftNumber: 2, shiftName: 'Morning', openedAt: new Date() },
      }];
      const prisma = {
        returnRecord: {
          count: jest.fn().mockResolvedValue(2),
          aggregate: jest.fn().mockResolvedValue({ _count: { _all: 2 }, _sum: { amountMinor: 500 } }),
          findMany: jest.fn().mockResolvedValue(records),
        },
      } as unknown as PrismaService;
      const result = await new BusinessService(prisma).getAdminReturns(admin, {
        reason: 'wrong item',
        minAmountMinor: 100,
        maxAmountMinor: 500,
        productName: 'latte',
        page: 1,
        pageSize: 1,
      });

      expect(prisma.returnRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          reason: { contains: 'wrong item', mode: 'insensitive' },
          amountMinor: { gte: 100, lte: 500 },
          product: { name: { contains: 'latte', mode: 'insensitive' } },
        }),
        take: 1,
      }));
      expect(result.totals).toEqual({ matchingReturns: 2, refundedAmountMinor: 500 });
    });

    it('rejects reset requests with an incorrect administrator password before deleting data', async () => {
      const deleteMany = jest.fn();
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ ...admin, passwordHash: '$2b$12$invalid' }) },
        syncReceipt: { deleteMany },
      } as unknown as PrismaService;
      await expect(new BusinessService(prisma).resetBusinessData(admin, {
        password: 'incorrect',
        confirmation: 'RESET BUSINESS DATA',
        backupConfirmed: true,
        offlinePolicyAccepted: true,
      })).rejects.toThrow('Administrator password is incorrect');
      expect(deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('BusinessService.getShiftReport', () => {
    const user: AuthenticatedUser = {
      id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
      username: 'cashier',
      displayName: 'Cashier',
      role: 'CASHIER',
      active: true,
    };
    const shiftId = 'd2cb7c19-1e59-4ff2-9e61-2f944dc1501f';
    const shift = {
      id: shiftId,
      openedBy: user.id,
      shiftNumber: 12,
      shiftName: 'Cashier',
      openedAt: new Date('2026-10-24T08:00:00.000Z'),
      closedAt: new Date('2026-10-24T16:00:00.000Z'),
      openUser: { id: user.id, username: user.username, displayName: user.displayName },
      closeUser: null,
    };

    it('returns shift totals and inventory-cost profit for the selected shift', async () => {
      const findUnique = jest.fn().mockResolvedValue(shift);
      const aggregate = jest.fn()
        .mockResolvedValueOnce({
          _count: { _all: 2 },
          _sum: { totalMinor: 3000, costMinor: new Prisma.Decimal('1250.5') },
        })
        .mockResolvedValueOnce({
          _count: { _all: 1 },
          _sum: { amountMinor: 200 },
        });
      const count = jest.fn().mockResolvedValue(0);
      const service = new BusinessService({
        shift: { findUnique },
        sale: { aggregate, count, findMany: jest.fn().mockResolvedValue([{ id: 'sale-1' }]) },
        returnRecord: { aggregate, findMany: jest.fn().mockResolvedValue([{ id: 'return-1' }]) },
      } as unknown as PrismaService);

      const result = await service.getShiftReport({ ...user, role: 'ADMIN' }, shiftId);

      expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: shiftId } }));
      expect(aggregate).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { shiftId } }));
      expect(aggregate).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { shiftId } }));
      expect(result).toMatchObject({
        id: shiftId,
        shiftNumber: 12,
        salesCount: 2,
        saleIds: ['sale-1'],
        grossRevenueMinor: 3000,
        returnsCount: 1,
        returnIds: ['return-1'],
        returnsAmountMinor: 200,
        grossProfitMinor: 1749,
      });
    });

    it('does not expose another cashier shift report', async () => {
      const service = new BusinessService({
        shift: { findUnique: jest.fn().mockResolvedValue({ ...shift, openedBy: 'another-user' }) },
      } as unknown as PrismaService);

      await expect(service.getShiftReport(user, shiftId)).rejects.toThrow(
        'You can only view your own shift report',
      );
    });
  });

  it('keeps cost details available to administrators', async () => {
    const findMany = jest.fn().mockResolvedValue([sale]);
    const service = new BusinessService({
      sale: { findMany },
    } as unknown as PrismaService);

    const result = await service.getSales({ ...user, role: 'ADMIN' });

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.not.objectContaining({ userId: user.id }),
    }));
    expect(result).toEqual([sale]);
  });

  it('rejects cashier requests for another cashier shift', async () => {
    const service = new BusinessService({
      shift: { findUnique: jest.fn().mockResolvedValue({ id: 'shift-id', openedBy: 'another-cashier' }) },
    } as unknown as PrismaService);

    await expect(service.getSales(user, undefined, undefined, 'd2cb7c19-1e59-4ff2-9e61-2f944dc1501f'))
      .rejects.toThrow('You can only view sales from your own shifts');
  });

  it('returns the single active terminal shift for any signed-in account', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const service = new BusinessService({
      shift: { findFirst },
    } as unknown as PrismaService);

    await service.getCurrentShift();

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { closedAt: null },
    }));
  });

  it('resolves a selected business day using Cairo 08:00 boundaries', async () => {
    const service = new BusinessService({} as PrismaService);
    const report = jest.spyOn(service, 'getSalesReport').mockResolvedValue(null as never);

    await service.getPeriodReport(user, 'business-day', '2025-10-21');

    expect(report).toHaveBeenCalledWith(
      user,
      '2025-10-21T05:00:00.000Z',
      '2025-10-22T05:00:00.000Z',
    );
  });

  it('returns period-specific per-shift totals and admin gross profit', async () => {
    const shiftId = 'd2cb7c19-1e59-4ff2-9e61-2f944dc1501f';
    const prisma = {
      shift: {
        findMany: jest.fn().mockResolvedValue([{
          id: shiftId,
          openUser: { id: user.id, username: user.username, displayName: user.displayName },
          closeUser: null,
          _count: { sales: 2 },
        }]),
      },
      sale: {
        groupBy: jest.fn()
          .mockResolvedValueOnce([{
            shiftId,
            _count: { _all: 2 },
            _sum: { totalMinor: 3000, costMinor: new Prisma.Decimal('1250.5') },
          }])
          .mockResolvedValueOnce([]),
      },
      returnRecord: {
        groupBy: jest.fn().mockResolvedValue([{
          shiftId,
          _count: { _all: 1 },
          _sum: { amountMinor: 200 },
        }]),
      },
    };
    const service = new BusinessService(prisma as unknown as PrismaService);

    const [result] = await service.getShifts({ ...user, role: 'ADMIN' });

    expect(result).toMatchObject({
      salesCount: 2,
      salesTotalMinor: 3000,
      returnsCount: 1,
      returnTotalMinor: 200,
      grossProfitMinor: 1749,
      salesWithMissingCost: 0,
    });
  });
});

describe('BusinessService receipt sequence synchronization', () => {
  it('returns the same assigned receipt number for an idempotent sync retry', async () => {
    const eventId = 'fdb9781b-961c-4ec8-a476-40e639578066';
    const shiftId = '6dd24406-a243-4d5a-98ae-bdd39ce50a62';
    const saleId = '0b6a1510-46c3-4f03-acf2-9ed55205e582';
    const productId = 'f76dd93c-f12b-457b-b8e3-bfa59d450503';
    const inventoryItemId = 'cb68b9e3-e6ae-481e-9581-806cb3edc17a';
    const cashier: AuthenticatedUser = {
      id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
      username: 'cashier',
      displayName: 'Cashier',
      role: 'CASHIER',
      active: true,
    };
    const storedSale = { id: saleId, userId: cashier.id, receiptNumber: 1 };
    const transaction = {
      shift: {
        findUnique: jest.fn().mockResolvedValue({
          id: shiftId,
          openedBy: cashier.id,
          closedAt: null,
        }),
      },
      sale: {
        findUnique: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(storedSale),
        create: jest.fn().mockResolvedValue(storedSale),
      },
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: productId,
          name: 'Coffee',
          active: true,
          basePriceMinor: 100,
          options: [],
          recipe: [],
          directInventoryItem: {
            id: inventoryItemId,
            averageUnitCostMinor: 50,
          },
          directStockQuantity: new Prisma.Decimal(1),
        }),
      },
      inventoryItem: { update: jest.fn().mockResolvedValue({}) },
      stockMovement: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ nextNumber: 2 }]),
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
      syncReceipt: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      syncReceipt: {
        findUnique: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ status: 'SYNCED', userId: cashier.id }),
      },
      sale: { findUnique: jest.fn().mockResolvedValue(storedSale) },
      $transaction: jest.fn((callback: (tx: typeof transaction) => unknown) => callback(transaction)),
    };
    const service = new BusinessService(prisma as unknown as PrismaService);
    const event = {
      eventId,
      actorId: cashier.id,
      type: 'SALE' as const,
      occurredAt: '2026-10-24T10:00:00.000Z',
      payload: {
        id: saleId,
        shiftId,
        orderType: 'DINE_IN' as const,
        paymentMethod: 'INSTAPAY' as const,
        customerName: 'Ahmed',
        lines: [{ productId, quantity: '1', cachedUnitPriceMinor: 100 }],
      },
    };

    const first = await service.sync(cashier, [event]);
    const retry = await service.sync(cashier, [event]);

    expect(first.results[0]).toMatchObject({ eventId, status: 'SYNCED', receiptNumber: 1 });
    expect(retry.results[0]).toMatchObject({ eventId, status: 'SYNCED', receiptNumber: 1 });
    expect(transaction.$queryRaw).toHaveBeenCalledTimes(2);
    expect(transaction.sale.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        receiptNumber: 1,
        shiftId,
        orderType: 'DINE_IN',
        paymentMethod: 'INSTAPAY',
        customerName: 'Ahmed',
        totalMinor: 100,
        costMinor: new Prisma.Decimal(50),
      }),
    }));
    expect(transaction.inventoryItem.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: inventoryItemId },
      data: { quantityOnHand: { decrement: new Prisma.Decimal(1) } },
    }));
    expect(transaction.stockMovement.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        inventoryItemId,
        source: 'SALE',
        sourceId: saleId,
      }),
    }));
    const createdLines = transaction.sale.create.mock.calls[0]?.[0].data.lines.create;
    expect(createdLines).toEqual(expect.arrayContaining([
      expect.objectContaining({
        productNameSnapshot: 'Coffee',
        unitPriceMinor: 100,
        lineTotalMinor: 100,
      }),
    ]));
  });

  describe('BusinessService product editing', () => {
    const admin: AuthenticatedUser = {
      id: 'e01e5ac5-d20e-4ac8-98ae-4aef57ea13dc',
      username: 'admin',
      displayName: 'Administrator',
      role: 'ADMIN',
      active: true,
    };
    const productId = 'f76dd93c-f12b-457b-b8e3-bfa59d450503';
    const body = {
      name: 'Updated Latte',
      sku: 'LATTE',
      description: null,
      categoryId: null,
      basePriceMinor: 3150,
      directInventoryItemId: null,
      directStockQuantity: '1',
      options: [],
      recipe: [],
    };
    const previous = {
      id: productId,
      name: 'Latte',
      sku: 'LATTE',
      description: null,
      categoryId: null,
      basePriceMinor: 2500,
      directInventoryItemId: null,
      directStockQuantity: new Prisma.Decimal('1'),
      options: [],
      recipe: [],
    };
    const updated = {
      ...previous,
      name: body.name,
      basePriceMinor: body.basePriceMinor,
    };

    function createService(overrides: {
      existing?: typeof previous | null;
      duplicate?: { id: string } | null;
    } = {}) {
      const auditCreate = jest.fn().mockResolvedValue({});
      const productFindFirst = jest.fn().mockResolvedValue(overrides.duplicate ?? null);
      const productUpdate = jest.fn().mockResolvedValue(updated);
      const productFindUnique = jest.fn().mockResolvedValue(overrides.existing === undefined ? previous : overrides.existing);
      const transaction = {
        product: {
          findUnique: productFindUnique,
          findFirst: productFindFirst,
          update: productUpdate,
        },
        auditEvent: { create: auditCreate },
      };
      const prisma = {
        $transaction: jest.fn((callback: (tx: typeof transaction) => unknown) => callback(transaction)),
      };
      return {
        service: new BusinessService(prisma as unknown as PrismaService),
        transaction,
        prisma,
        auditCreate,
        productFindFirst,
        productUpdate,
        productFindUnique,
      };
    }

    it('updates the existing product and audits previous and new values without touching historical sales', async () => {
      const mocks = createService();

      await mocks.service.saveProduct(admin, body, productId);

      expect(mocks.productUpdate).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: productId },
        data: expect.objectContaining({
          name: 'Updated Latte',
          basePriceMinor: 3150,
        }),
      }));
      expect(mocks.auditCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          actorId: admin.id,
          action: 'PRODUCT_UPDATED',
          entityType: 'Product',
          entityId: productId,
          occurredAt: expect.any(Date),
          details: expect.objectContaining({
            previous: expect.objectContaining({ name: 'Latte', basePriceMinor: 2500 }),
            current: expect.objectContaining({ name: 'Updated Latte', basePriceMinor: 3150 }),
          }),
        }),
      }));
      expect(mocks.transaction).not.toHaveProperty('saleLine');
    });

    it('rejects a normalized duplicate product name without updating a product', async () => {
      const mocks = createService({ duplicate: { id: 'another-product' } });

      await expect(mocks.service.saveProduct(admin, { ...body, name: ' updated latte ' }, productId))
        .rejects.toThrow('A product with this name already exists');

      expect(mocks.productUpdate).not.toHaveBeenCalled();
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    });

    it('allows saving another field on an existing legacy duplicate without recreating or renaming it', async () => {
      const sameNameBody = { ...body, name: 'Latte' };
      const mocks = createService({ duplicate: { id: 'another-legacy-product' } });

      await mocks.service.saveProduct(admin, sameNameBody, productId);

      expect(mocks.productFindFirst).not.toHaveBeenCalled();
      expect(mocks.productUpdate).toHaveBeenCalledTimes(1);
    });

    it('rejects a missing product rather than creating a replacement', async () => {
      const mocks = createService({ existing: null });

      await expect(mocks.service.saveProduct(admin, body, productId)).rejects.toThrow('Product not found');

      expect(mocks.productUpdate).not.toHaveBeenCalled();
      expect(mocks.auditCreate).not.toHaveBeenCalled();
    });
  });

  describe('BusinessService shift backup hooks', () => {
    const cashier: AuthenticatedUser = {
      id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
      username: 'cashier',
      displayName: 'Cashier',
      role: 'CASHIER',
      active: true,
    };
    const shiftId = '6dd24406-a243-4d5a-98ae-bdd39ce50a62';
    const event = {
      eventId: 'fdb9781b-961c-4ec8-a476-40e639578066',
      actorId: cashier.id,
      type: 'SHIFT_OPEN' as const,
      occurredAt: '2026-10-28T08:00:00.000Z',
      payload: { id: shiftId, openingCashMinor: 12500 },
    };

    function makePrisma(existingShift: { id: string; openedBy: string; closedAt: Date | null } | null = null) {
      const transaction = {
        syncReceipt: {
          findUnique: jest.fn().mockResolvedValue(null),
          upsert: jest.fn().mockResolvedValue({}),
        },
        shift: {
          findUnique: jest.fn().mockResolvedValue(existingShift),
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: shiftId }),
          update: jest.fn().mockResolvedValue({ id: shiftId }),
        },
        auditEvent: { create: jest.fn().mockResolvedValue({}) },
        $queryRaw: jest.fn().mockResolvedValue([]),
      };
      return {
        transaction,
        prisma: {
          shift: {
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue(null),
          },
          syncReceipt: {
            findUnique: jest.fn().mockResolvedValue(null),
            upsert: jest.fn().mockResolvedValue({}),
          },
          $transaction: jest.fn((callback: (tx: typeof transaction) => unknown) => callback(transaction)),
        } as unknown as PrismaService,
      };
    }

    it('creates a backup after the synced shift-open event is committed', async () => {
      const { prisma, transaction } = makePrisma();
      const backupRunner = jest.fn().mockResolvedValue(undefined);
      const result = await new BusinessService(prisma, backupRunner).sync(cashier, [event]);

      expect(result.results[0]).toMatchObject({ eventId: event.eventId, status: 'SYNCED' });
      expect(transaction.syncReceipt.upsert).toHaveBeenCalled();
      expect(transaction.shift.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ openingCashMinor: 12500 }),
      }));
      expect(backupRunner).toHaveBeenCalledWith('SHIFT_OPEN', shiftId);
    });

    it('returns a shift conflict when a concurrent open violates the terminal uniqueness constraint', async () => {
      const { prisma, transaction } = makePrisma();
      transaction.shift.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      }));
      jest.spyOn(prisma.shift, 'findFirst').mockResolvedValue({ id: 'another-shift' } as never);

      const result = await new BusinessService(prisma).sync(cashier, [event]);

      expect(result.results[0]).toMatchObject({
        eventId: event.eventId,
        status: 'CONFLICT',
        message: 'Another shift is active. Close it before opening a new shift.',
      });
    });

    it('creates a backup after the synced shift-close event is committed', async () => {
      const { prisma, transaction } = makePrisma({
        id: shiftId,
        openedBy: cashier.id,
        closedAt: null,
      });
      const backupRunner = jest.fn().mockResolvedValue(undefined);
      const closeEvent = {
        ...event,
        eventId: '4db9781b-961c-4ec8-a476-40e639578066',
        type: 'SHIFT_CLOSE' as const,
        payload: { id: shiftId, note: 'End of shift' },
      };

      const result = await new BusinessService(prisma, backupRunner).sync(cashier, [closeEvent]);

      expect(result.results[0]).toMatchObject({ eventId: closeEvent.eventId, status: 'SYNCED' });
      expect(transaction.shift.update).toHaveBeenCalled();
      expect(backupRunner).toHaveBeenCalledWith('SHIFT_CLOSE', shiftId);
    });

    it('keeps the synced shift event when the automatic backup fails', async () => {
      const { prisma, transaction } = makePrisma();
      const backupRunner = jest.fn().mockRejectedValue(new Error('disk unavailable'));
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await new BusinessService(prisma, backupRunner).sync(cashier, [event]);

      expect(result.results[0]).toMatchObject({ eventId: event.eventId, status: 'SYNCED' });
      expect(transaction.syncReceipt.upsert).toHaveBeenCalled();
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });
  });
});
