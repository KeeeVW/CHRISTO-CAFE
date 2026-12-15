import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  cashierExpenseSchema,
  createExpenseSchema,
  deleteExpenseSchema,
  expenseCategorySchema,
  expensesQuerySchema,
  updateExpenseCategorySchema,
  updateExpenseSchema,
} from '@christo-cafe/contracts';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

const expenseInclude = {
  category: { select: { id: true, name: true } },
  shift: { select: { id: true, shiftNumber: true, shiftName: true, openedAt: true, closedAt: true } },
  user: { select: { id: true, displayName: true, username: true } },
} satisfies Prisma.ExpenseInclude;

function snapshot(expense: {
  amountMinor: number; description: string; categoryId: string | null; paymentMethod: string | null;
  occurredAt: Date; shiftId: string | null;
}) {
  return {
    amountMinor: expense.amountMinor,
    description: expense.description,
    categoryId: expense.categoryId,
    paymentMethod: expense.paymentMethod,
    occurredAt: expense.occurredAt.toISOString(),
    shiftId: expense.shiftId,
  };
}

/**
 * Operating expenses (bills, cleaning supplies, repairs …). Stock bought from suppliers is a
 * Purchase, not an Expense, so it is never counted twice. Expenses are soft-deleted only.
 */
@Injectable()
export class ExpensesService {
  constructor(private readonly prisma: PrismaService) {}

  private async audit(tx: Tx, actorId: string, action: string, entityType: string, entityId: string, details?: Prisma.InputJsonValue) {
    await tx.auditEvent.create({ data: { actorId, action, entityType, entityId, details, occurredAt: new Date() } });
  }

  private async assertCategory(tx: Tx, categoryId: string | null | undefined) {
    if (!categoryId) return;
    const category = await tx.expenseCategory.findUnique({ where: { id: categoryId } });
    if (!category?.active) throw new BadRequestException('Selected expense category is unavailable');
  }

  private async assertShift(tx: Tx, shiftId: string | null | undefined) {
    if (!shiftId) return;
    const shift = await tx.shift.findUnique({ where: { id: shiftId }, select: { id: true } });
    if (!shift) throw new BadRequestException('Selected shift was not found');
  }

  async list(rawQuery: unknown) {
    const query = expensesQuerySchema.parse(rawQuery);
    const search = query.search?.trim();
    const where: Prisma.ExpenseWhereInput = {
      ...(query.includeDeleted === 'true' ? {} : { deletedAt: null }),
      ...(query.from || query.to ? { occurredAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.shiftId ? { shiftId: query.shiftId } : {}),
      ...(search
        ? {
            OR: [
              { description: { contains: search, mode: 'insensitive' } },
              { category: { name: { contains: search, mode: 'insensitive' } } },
              { user: { displayName: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const activeWhere: Prisma.ExpenseWhereInput = { ...where, deletedAt: null };
    const [total, sums, records] = await Promise.all([
      this.prisma.expense.count({ where }),
      this.prisma.expense.aggregate({ where: activeWhere, _sum: { amountMinor: true }, _count: { _all: true } }),
      this.prisma.expense.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: expenseInclude,
      }),
    ]);
    return {
      records,
      totals: { count: sums._count._all, amountMinor: sums._sum.amountMinor ?? 0 },
      pagination: { page: query.page, pageSize: query.pageSize, total },
    };
  }

  async get(id: string) {
    const expense = await this.prisma.expense.findUnique({ where: { id }, include: expenseInclude });
    if (!expense) throw new NotFoundException('Expense was not found');
    const history = await this.prisma.auditEvent.findMany({
      where: { entityType: 'Expense', entityId: id },
      orderBy: { occurredAt: 'asc' },
      include: { actor: { select: { displayName: true, username: true } } },
    });
    return { ...expense, history };
  }

  async create(user: AuthenticatedUser, rawBody: unknown) {
    const body = createExpenseSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      await this.assertCategory(tx, body.categoryId);
      // Link to the open shift by default so the shift summary shows the money that went out.
      let shiftId = body.shiftId;
      if (shiftId === undefined) {
        const open = await tx.shift.findFirst({ where: { closedAt: null }, select: { id: true } });
        shiftId = open?.id ?? null;
      }
      await this.assertShift(tx, shiftId);
      const expense = await tx.expense.create({
        data: {
          amountMinor: body.amountMinor,
          description: body.description,
          categoryId: body.categoryId ?? null,
          paymentMethod: body.paymentMethod ?? null,
          occurredAt: body.occurredAt ? new Date(body.occurredAt) : new Date(),
          shiftId: shiftId ?? null,
          recordedBy: user.id,
        },
        include: expenseInclude,
      });
      await this.audit(tx, user.id, 'EXPENSE_CREATED', 'Expense', expense.id, { current: snapshot(expense) });
      return expense;
    });
  }

  /** A cashier records money paid from the drawer during their own open shift. */
  async createForCashier(user: AuthenticatedUser, rawBody: unknown) {
    if (user.role !== 'CASHIER') throw new ForbiddenException('Only cashier accounts record drawer expenses here');
    const body = cashierExpenseSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const shift = await tx.shift.findFirst({ where: { closedAt: null, openedBy: user.id }, select: { id: true } });
      if (!shift) throw new ConflictException('Open your shift before recording an expense');
      await this.assertCategory(tx, body.categoryId);
      const expense = await tx.expense.create({
        data: {
          amountMinor: body.amountMinor,
          description: body.description,
          categoryId: body.categoryId ?? null,
          paymentMethod: body.paymentMethod,
          occurredAt: new Date(),
          shiftId: shift.id,
          recordedBy: user.id,
        },
        include: expenseInclude,
      });
      await this.audit(tx, user.id, 'EXPENSE_CREATED', 'Expense', expense.id, { current: snapshot(expense), recordedByCashier: true });
      return expense;
    });
  }

  async activeCategories() {
    return this.prisma.expenseCategory.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    });
  }

  async update(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = updateExpenseSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.expense.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('Expense was not found');
      if (previous.deletedAt) throw new ConflictException('A deleted expense cannot be edited');
      if (body.categoryId !== undefined) await this.assertCategory(tx, body.categoryId);
      if (body.shiftId !== undefined) await this.assertShift(tx, body.shiftId);
      const expense = await tx.expense.update({
        where: { id },
        data: {
          ...(body.amountMinor !== undefined ? { amountMinor: body.amountMinor } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
          ...(body.paymentMethod !== undefined ? { paymentMethod: body.paymentMethod } : {}),
          ...(body.occurredAt !== undefined ? { occurredAt: new Date(body.occurredAt) } : {}),
          ...(body.shiftId !== undefined ? { shiftId: body.shiftId } : {}),
          updatedBy: user.id,
        },
        include: expenseInclude,
      });
      await this.audit(tx, user.id, 'EXPENSE_UPDATED', 'Expense', id, { previous: snapshot(previous), current: snapshot(expense) });
      return expense;
    });
  }

  async remove(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = deleteExpenseSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.expense.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('Expense was not found');
      if (previous.deletedAt) throw new ConflictException('This expense was already deleted');
      const expense = await tx.expense.update({
        where: { id },
        data: { deletedAt: new Date(), deletedBy: user.id, deleteReason: body.reason },
        include: expenseInclude,
      });
      await this.audit(tx, user.id, 'EXPENSE_DELETED', 'Expense', id, { previous: snapshot(previous), reason: body.reason });
      return expense;
    });
  }

  async categories() {
    const [categories, usage] = await Promise.all([
      this.prisma.expenseCategory.findMany({ orderBy: [{ active: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.expense.groupBy({ by: ['categoryId'], where: { deletedAt: null }, _count: { _all: true }, _sum: { amountMinor: true } }),
    ]);
    const usageMap = new Map(usage.map((row) => [row.categoryId, row]));
    return categories.map((category) => ({
      ...category,
      expenseCount: usageMap.get(category.id)?._count._all ?? 0,
      amountMinor: usageMap.get(category.id)?._sum.amountMinor ?? 0,
    }));
  }

  async createCategory(user: AuthenticatedUser, rawBody: unknown) {
    const body = expenseCategorySchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const duplicate = await tx.expenseCategory.findFirst({ where: { name: { equals: body.name, mode: 'insensitive' } } });
      if (duplicate) throw new ConflictException('An expense category with this name already exists');
      const max = await tx.expenseCategory.aggregate({ _max: { sortOrder: true } });
      const category = await tx.expenseCategory.create({ data: { name: body.name, sortOrder: (max._max.sortOrder ?? 0) + 1 } });
      await this.audit(tx, user.id, 'EXPENSE_CATEGORY_CREATED', 'ExpenseCategory', category.id, { name: category.name });
      return category;
    });
  }

  async updateCategory(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = updateExpenseCategorySchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.expenseCategory.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('Expense category was not found');
      if (body.name) {
        const duplicate = await tx.expenseCategory.findFirst({ where: { id: { not: id }, name: { equals: body.name, mode: 'insensitive' } } });
        if (duplicate) throw new ConflictException('An expense category with this name already exists');
      }
      const category = await tx.expenseCategory.update({ where: { id }, data: body });
      await this.audit(tx, user.id, 'EXPENSE_CATEGORY_UPDATED', 'ExpenseCategory', id, {
        previous: { name: previous.name, active: previous.active },
        current: { name: category.name, active: category.active },
      });
      return category;
    });
  }
}
