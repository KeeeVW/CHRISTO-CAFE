import { Prisma } from '@prisma/client';
import { BusinessService } from './business.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';

describe('BusinessService sale-line return limits', () => {
  const cashier: AuthenticatedUser = {
    id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
    username: 'cashier',
    displayName: 'Cashier',
    role: 'CASHIER',
    active: true,
  };
  const saleLine = {
    id: 'd2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
    productId: 'f76dd93f-c12b-457b-b8e3-bfa59d450503',
    quantity: new Prisma.Decimal('2'),
    lineTotalMinor: 1000,
  };
  const makeService = (existingQuantity: string, existingAmount: number) => {
    const tx = {
      returnRecord: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _sum: { returnedQuantity: new Prisma.Decimal(existingQuantity), amountMinor: existingAmount } }),
        create: jest.fn().mockResolvedValue({ id: 'return-id', amountMinor: 400, returnedQuantity: new Prisma.Decimal('1'), saleId: 'sale-id', saleLineId: saleLine.id }),
      },
      sale: { findUnique: jest.fn().mockResolvedValue({ id: 'sale-id', lines: [saleLine] }) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    return { service: new BusinessService({} as PrismaService), tx };
  };
  const event = (quantity: string, amountMinor: number) => ({
    eventId: 'a2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
    actorId: cashier.id,
    type: 'RETURN' as const,
    occurredAt: new Date().toISOString(),
    payload: {
      id: 'b2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
      amountMinor, returnedQuantity: quantity, reason: 'Partial return',
      saleId: 'c2cb7c19-1e59-4ff2-9e61-2f944dc1501f', saleLineId: saleLine.id,
      productId: saleLine.productId, shiftId: null,
    },
  });
  const apply = (service: BusinessService, tx: object, value: object) =>
    (service as unknown as { applySyncEvent: (client: object, actor: AuthenticatedUser, event: object) => Promise<void> })
      .applySyncEvent(tx, cashier, value);

  it('accepts a partial return and records the sale line quantity', async () => {
    const { service, tx } = makeService('0', 0);
    await apply(service, tx, event('1', 400));
    expect(tx.returnRecord.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ returnedQuantity: new Prisma.Decimal('1'), saleLineId: saleLine.id }),
    }));
  });

  it('rejects repeated returns that exceed remaining quantity', async () => {
    const { service, tx } = makeService('1.5', 800);
    await expect(apply(service, tx, event('0.6', 300)))
      .rejects.toThrow('remaining refundable quantity');
  });

  it('rejects excessive refund amounts', async () => {
    const { service, tx } = makeService('0', 0);
    await expect(apply(service, tx, event('1', 1001)))
      .rejects.toThrow('remaining refundable amount');
  });

  it('locks the sale line before calculating cumulative returns', async () => {
    const { service, tx } = makeService('0', 0);
    await apply(service, tx, event('1', 400));
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.returnRecord.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { saleLineId: saleLine.id } }));
  });

  it('treats a repeated return event id as idempotent', async () => {
    const { service, tx } = makeService('0', 0);
    tx.returnRecord.findUnique.mockResolvedValue({ userId: cashier.id });
    await apply(service, tx, event('1', 400));
    expect(tx.returnRecord.create).not.toHaveBeenCalled();
  });
});
