import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  cancelHeldOrderSchema,
  heldOrderSchema,
  settingsUpdateSchema,
  type HeldOrderLine,
} from '@christo-cafe/contracts';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { readSettings, readTableCount } from './settings';

type Tx = Prisma.TransactionClient;

const heldOrderInclude = {
  creator: { select: { id: true, displayName: true, username: true } },
} satisfies Prisma.HeldOrderInclude;

function lineTotal(line: HeldOrderLine): number {
  return Math.round(line.unitPriceMinor * Number(line.quantity));
}

/**
 * Open bills ("held orders"): an order kept aside for a table or a named customer until they pay.
 * They are not sales: nothing is counted and no stock moves until the bill is paid at the POS,
 * which records a normal sale and closes the bill in the same transaction.
 */
@Injectable()
export class HeldOrdersService {
  constructor(private readonly prisma: PrismaService) {}

  private async audit(tx: Tx, actorId: string, action: string, entityId: string, details?: Prisma.InputJsonValue) {
    await tx.auditEvent.create({ data: { actorId, action, entityType: 'HeldOrder', entityId, details, occurredAt: new Date() } });
  }

  private async assertCashierWithOpenShift(tx: Tx, user: AuthenticatedUser) {
    if (user.role !== 'CASHIER') throw new ForbiddenException('Only cashier accounts can manage open bills');
    const shift = await tx.shift.findFirst({ where: { closedAt: null, openedBy: user.id }, select: { id: true } });
    if (!shift) throw new ConflictException('Open your shift before saving a bill');
  }

  private async validate(tx: Tx, rawBody: unknown) {
    const body = heldOrderSchema.parse(rawBody);
    const tableCount = await readTableCount(tx);
    if (body.tableNumber && body.tableNumber > tableCount) {
      throw new BadRequestException(`Table ${body.tableNumber} does not exist`);
    }
    const productIds = [...new Set(body.lines.map((line) => line.productId))];
    const found = await tx.product.count({ where: { id: { in: productIds } } });
    if (found !== productIds.length) throw new BadRequestException('A product in this bill was not found');
    const totalMinor = body.lines.reduce((sum, line) => sum + lineTotal(line), 0);
    if (!Number.isSafeInteger(totalMinor) || totalMinor > 2_000_000_000) {
      throw new BadRequestException('Bill total exceeds the supported amount');
    }
    return {
      label: body.label?.trim() || null,
      tableNumber: body.tableNumber ?? null,
      orderType: body.orderType,
      note: body.note?.trim() || null,
      lines: body.lines.map((line) => ({
        productId: line.productId,
        optionId: line.optionId ?? null,
        productName: line.productName,
        optionName: line.optionName ?? null,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
      })),
      totalMinor,
    };
  }

  async listOpen() {
    return this.prisma.heldOrder.findMany({
      where: { status: 'OPEN' },
      orderBy: [{ createdAt: 'asc' }],
      include: heldOrderInclude,
    });
  }

  async create(user: AuthenticatedUser, rawBody: unknown) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertCashierWithOpenShift(tx, user);
      const data = await this.validate(tx, rawBody);
      const order = await tx.heldOrder.create({
        data: { ...data, createdBy: user.id },
        include: heldOrderInclude,
      });
      await this.audit(tx, user.id, 'HELD_ORDER_CREATED', order.id, {
        orderNumber: order.orderNumber, label: order.label, tableNumber: order.tableNumber, totalMinor: order.totalMinor,
      });
      return order;
    });
  }

  async update(user: AuthenticatedUser, id: string, rawBody: unknown) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertCashierWithOpenShift(tx, user);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "HeldOrder" WHERE "id" = ${id}::uuid FOR UPDATE`);
      const previous = await tx.heldOrder.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('The open bill was not found');
      if (previous.status !== 'OPEN') throw new ConflictException(previous.status === 'PAID' ? 'This bill was already paid' : 'This bill was cancelled');
      const data = await this.validate(tx, rawBody);
      const order = await tx.heldOrder.update({
        where: { id },
        data: { ...data, updatedBy: user.id },
        include: heldOrderInclude,
      });
      await this.audit(tx, user.id, 'HELD_ORDER_UPDATED', id, {
        previous: { label: previous.label, tableNumber: previous.tableNumber, totalMinor: previous.totalMinor, lines: previous.lines },
        current: { label: order.label, tableNumber: order.tableNumber, totalMinor: order.totalMinor, lines: order.lines },
      });
      return order;
    });
  }

  async cancel(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = cancelHeldOrderSchema.parse(rawBody ?? {});
    return this.prisma.$transaction(async (tx) => {
      if (user.role !== 'ADMIN') await this.assertCashierWithOpenShift(tx, user);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "HeldOrder" WHERE "id" = ${id}::uuid FOR UPDATE`);
      const previous = await tx.heldOrder.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('The open bill was not found');
      if (previous.status !== 'OPEN') throw new ConflictException(previous.status === 'PAID' ? 'This bill was already paid' : 'This bill was cancelled');
      const order = await tx.heldOrder.update({
        where: { id },
        data: { status: 'CANCELLED', closedAt: new Date(), closedBy: user.id, updatedBy: user.id, cancelReason: body.reason?.trim() || null },
        include: heldOrderInclude,
      });
      await this.audit(tx, user.id, 'HELD_ORDER_CANCELLED', id, {
        orderNumber: order.orderNumber, label: order.label, tableNumber: order.tableNumber, totalMinor: order.totalMinor, reason: order.cancelReason,
      });
      return order;
    });
  }

  async getSettings() {
    return readSettings(this.prisma);
  }

  async saveSettings(user: AuthenticatedUser, rawBody: unknown) {
    const body = settingsUpdateSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const previous = await readSettings(tx);
      for (const [key, rawValue] of Object.entries(body)) {
        const value = rawValue === null ? Prisma.JsonNull : rawValue;
        await tx.appSetting.upsert({
          where: { key },
          create: { key, value, updatedBy: user.id },
          update: { value, updatedBy: user.id },
        });
      }
      await tx.auditEvent.create({
        data: { actorId: user.id, action: 'SETTINGS_UPDATED', entityType: 'AppSetting', entityId: 'settings', details: { previous, current: body }, occurredAt: new Date() },
      });
      return readSettings(tx);
    });
  }
}
