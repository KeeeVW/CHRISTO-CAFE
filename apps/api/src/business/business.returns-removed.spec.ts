import { BusinessService } from './business.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';

describe('BusinessService returns removal (V2)', () => {
  const cashier: AuthenticatedUser = {
    id: '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0',
    username: 'cashier',
    displayName: 'Cashier',
    role: 'CASHIER',
    active: true,
  };
  const event = {
    eventId: 'a2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
    actorId: cashier.id,
    type: 'RETURN' as const,
    occurredAt: new Date().toISOString(),
    payload: {
      id: 'b2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
      amountMinor: 400, returnedQuantity: '1', reason: 'Queued on an old device',
      saleId: 'c2cb7c19-1e59-4ff2-9e61-2f944dc1501f', saleLineId: 'd2cb7c19-1e59-4ff2-9e61-2f944dc1501f',
      productId: null, shiftId: null,
    },
  };

  it('answers a return still queued on a device with a conflict and records nothing', async () => {
    const tx = {
      returnRecord: { findUnique: jest.fn(), create: jest.fn() },
      auditEvent: { create: jest.fn() },
    };
    const service = new BusinessService({} as PrismaService);
    const apply = (service as unknown as { applySyncEvent: (client: object, actor: AuthenticatedUser, value: object) => Promise<void> })
      .applySyncEvent.bind(service);
    await expect(apply(tx, cashier, event)).rejects.toThrow('Returns are no longer recorded');
    expect(tx.returnRecord.create).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it('no longer exposes return listing methods', () => {
    const service = new BusinessService({} as PrismaService) as unknown as Record<string, unknown>;
    expect(service.getReturns).toBeUndefined();
    expect(service.getAdminReturns).toBeUndefined();
  });
});
