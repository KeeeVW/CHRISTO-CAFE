import { existsSync } from 'node:fs';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { Prisma } from '@prisma/client';
import { compare, hash } from 'bcrypt';
import {
  createInventoryItemSchema,
  createProductSchema,
  createSupplierSchema,
  createUserSchema,
  inventoryAdjustmentSchema,
  purchaseReceiptSchema,
  adminReturnsQuerySchema,
  resetBusinessDataSchema,
  syncEventSchema,
  updateUserSchema,
  type SyncEvent,
  type AdminReturnsQuery,
} from '@christo-cafe/contracts';
import {
  cairoBusinessDayBounds,
  cairoCalendarMonth,
  cairoDate,
  cairoMonthBounds,
} from '@christo-cafe/contracts';
import type { AuthenticatedUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

type TransactionClient = Prisma.TransactionClient;
type ShiftBackupReason = 'SHIFT_OPEN' | 'SHIFT_CLOSE';
type ShiftBackupRunner = (reason: ShiftBackupReason, shiftId: string) => Promise<void>;
export const SHIFT_BACKUP_RUNNER = 'SHIFT_BACKUP_RUNNER';
const execFileAsync = promisify(execFile);

function isUniqueConstraintViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export async function runShiftBackup(reason: ShiftBackupReason, shiftId: string): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('Automatic shift backups require the configured Windows host.');
  }
  const projectRoot = process.env.CHRISTO_CAFE_INSTALL_ROOT ?? resolve(__dirname, '../../../../');
  const packagedScript = resolve(__dirname, '../../scripts/Backup-ChristoCafe.ps1');
  const developmentScript = resolve(projectRoot, 'scripts', 'Backup-ChristoCafe.ps1');
  const scriptPath = existsSync(packagedScript) ? packagedScript : developmentScript;
  const powershellPath = resolve(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await execFileAsync(powershellPath, [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '-OutputDirectory',
    process.env.CHRISTO_CAFE_BACKUP_DIR ?? 'C:\\CHRISTO-CAFE-Backups',
    '-Reason',
    reason,
    '-ShiftId',
    shiftId,
  ], {
    cwd: projectRoot,
    windowsHide: true,
    timeout: 600_000,
    maxBuffer: 2 * 1024 * 1024,
  });
}

const publicUserSelect = {
  id: true,
  username: true,
  displayName: true,
  role: true,
  active: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

function parseRange(from?: string, to?: string): { gte?: Date; lt?: Date } {
  const range: { gte?: Date; lt?: Date } = {};
  if (from) {
    const date = new Date(from);
    if (!Number.isFinite(date.getTime())) throw new BadRequestException('Invalid from date');
    range.gte = date;
  }
  if (to) {
    const date = new Date(to);
    if (!Number.isFinite(date.getTime())) throw new BadRequestException('Invalid to date');
    range.lt = date;
  }
  if (range.gte && range.lt && range.gte >= range.lt) {
    throw new BadRequestException('The from date must be before the to date');
  }
  return range;
}

function quantityDecimal(value: string): Prisma.Decimal {
  const quantity = new Prisma.Decimal(value);
  if (quantity.lte(0) || quantity.gt(1_000_000)) {
    throw new BadRequestException('Quantity must be greater than zero and within the supported range');
  }
  return quantity;
}

function toBaseQuantity(value: string, factor: Prisma.Decimal): Prisma.Decimal {
  const converted = quantityDecimal(value).mul(factor);
  if (converted.decimalPlaces() > 3) {
    throw new BadRequestException('Converted quantity exceeds the inventory precision of three decimal places');
  }
  return converted;
}

function toMoneyMinor(value: Prisma.Decimal): number {
  const rounded = value.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  if (!rounded.isFinite() || rounded.lt(0) || rounded.gt(2_000_000_000)) {
    throw new BadRequestException('Calculated amount is outside the supported range');
  }
  return rounded.toNumber();
}

@Injectable()
export class BusinessService {
  private resetInProgress = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SHIFT_BACKUP_RUNNER) private readonly shiftBackupRunner: ShiftBackupRunner = runShiftBackup,
  ) {}

  async getCatalog() {
    return this.prisma.product.findMany({
      where: { active: true },
      orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        sku: true,
        description: true,
        basePriceMinor: true,
        category: { select: { id: true, name: true } },
        options: {
          where: { active: true },
          select: { id: true, name: true, priceAdjustmentMinor: true },
          orderBy: { name: 'asc' },
        },
      },
    });
  }

  async getCurrentShift() {
    const shift = await this.prisma.shift.findFirst({
      where: {
        closedAt: null,
      },
      orderBy: { openedAt: 'desc' },
      include: {
        openUser: { select: { id: true, displayName: true, username: true } },
        _count: { select: { sales: true } },
      },
    });
    return shift;
  }

  async getOverview(user: AuthenticatedUser, now = new Date()) {
    const activeShift = await this.prisma.shift.findFirst({
      where: { closedAt: null },
      orderBy: { openedAt: 'desc' },
      include: {
        openUser: { select: { id: true, username: true, displayName: true } },
      },
    });
    const scopedShift = activeShift
      && (user.role === 'ADMIN' || activeShift.openedBy === user.id)
      ? activeShift
      : null;
    const businessDate = cairoDate(now);
    const month = cairoCalendarMonth(now);
    const businessDay = cairoBusinessDayBounds(businessDate);
    const monthRange = cairoMonthBounds(month);
    const currentShiftMetrics = await this.getPeriodMetrics(
      user,
      scopedShift ? { shiftId: scopedShift.id } : null,
    );
    if (user.role !== 'ADMIN') {
      return {
        businessDate,
        activeShift: scopedShift,
        currentShift: currentShiftMetrics,
      };
    }
    const [businessDayMetrics, monthMetrics] = await Promise.all([
      this.getPeriodMetrics(user, {
        occurredAt: { gte: businessDay.from, lt: businessDay.to },
      }),
      this.getPeriodMetrics(user, {
        occurredAt: { gte: monthRange.from, lt: monthRange.to },
      }),
    ]);
    return {
      businessDate,
      month,
      activeShift: scopedShift,
      currentShift: currentShiftMetrics,
      businessDay: businessDayMetrics,
      monthToDate: monthMetrics,
    };
  }

  private async getPeriodMetrics(
    user: AuthenticatedUser,
    period: { shiftId?: string; occurredAt?: { gte?: Date; lt?: Date } } | null,
  ) {
    if (!period) {
      return {
        salesCount: 0,
        salesTotalMinor: 0,
        returnsCount: 0,
        returnTotalMinor: 0,
        ...(user.role === 'ADMIN' ? { grossProfitMinor: 0, salesWithMissingCost: 0 } : {}),
        topProducts: [],
      };
    }
    const salesWhere: Prisma.SaleWhereInput = {
      ...period,
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
    };
    const returnWhere: Prisma.ReturnRecordWhereInput = {
      ...(typeof period.shiftId === 'string' ? { shiftId: period.shiftId } : {}),
      ...(period.occurredAt ? { occurredAt: period.occurredAt } : {}),
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
    };
    const [sales, returns, products, missingCostCount] = await Promise.all([
      this.prisma.sale.aggregate({
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
      }),
      this.prisma.returnRecord.aggregate({
        where: returnWhere,
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      this.prisma.saleLine.groupBy({
        by: ['productId', 'productNameSnapshot'],
        where: { sale: salesWhere },
        _sum: { quantity: true, lineTotalMinor: true },
        orderBy: { _sum: { quantity: 'desc' } },
        take: 6,
      }),
      user.role === 'ADMIN'
        ? this.prisma.sale.count({ where: { ...salesWhere, costMinor: null } })
        : Promise.resolve(null),
    ]);
    const salesTotalMinor = sales._sum.totalMinor ?? 0;
    const knownCostMinor = sales._sum.costMinor !== null && sales._sum.costMinor !== undefined
      ? toMoneyMinor(sales._sum.costMinor)
      : 0;
    return {
      salesCount: sales._count._all,
      salesTotalMinor,
      returnsCount: returns._count._all,
      returnTotalMinor: returns._sum.amountMinor ?? 0,
      ...(user.role === 'ADMIN'
        ? {
            grossProfitMinor: missingCostCount === 0 ? salesTotalMinor - knownCostMinor : null,
            salesWithMissingCost: missingCostCount,
          }
        : {}),
      topProducts: products.map((product) => ({
        productId: product.productId,
        productName: product.productNameSnapshot,
        quantity: product._sum.quantity?.toString() ?? '0',
        salesMinor: product._sum.lineTotalMinor ?? 0,
      })),
    };
  }

  async getShifts(user: AuthenticatedUser) {
    const shifts = await this.prisma.shift.findMany({
      where: user.role === 'ADMIN' ? {} : { openedBy: user.id },
      orderBy: { openedAt: 'desc' },
      include: {
        openUser: { select: { id: true, username: true, displayName: true } },
        closeUser: { select: { id: true, username: true, displayName: true } },
        _count: { select: { sales: true } },
      },
    });
    const shiftIds = shifts.map((shift) => shift.id);
    const [sales, returns, missingCostSales] = await Promise.all([
      this.prisma.sale.groupBy({
        by: ['shiftId'],
        where: { shiftId: { in: shiftIds } },
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
      }),
      this.prisma.returnRecord.groupBy({
        by: ['shiftId'],
        where: { shiftId: { in: shiftIds } },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      user.role === 'ADMIN'
        ? this.prisma.sale.groupBy({
            by: ['shiftId'],
            where: { shiftId: { in: shiftIds }, costMinor: null },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);
    const salesByShift = new Map(sales.map((record) => [record.shiftId, record]));
    const returnsByShift = new Map(returns.map((record) => [record.shiftId, record]));
    const missingCostsByShift = new Map(missingCostSales.map((record) => [record.shiftId, record._count._all]));
    return shifts.map((shift) => {
      const shiftSales = salesByShift.get(shift.id);
      const shiftReturns = returnsByShift.get(shift.id);
      const missingCostCount = missingCostsByShift.get(shift.id) ?? 0;
      const salesTotalMinor = shiftSales?._sum.totalMinor ?? 0;
      const knownCostMinor = shiftSales?._sum.costMinor != null
        ? toMoneyMinor(shiftSales._sum.costMinor)
        : 0;
      return {
        ...shift,
        salesCount: shiftSales?._count._all ?? 0,
        salesTotalMinor,
        returnsCount: shiftReturns?._count._all ?? 0,
        returnTotalMinor: shiftReturns?._sum.amountMinor ?? 0,
        ...(user.role === 'ADMIN'
          ? {
              grossProfitMinor: missingCostCount === 0 ? salesTotalMinor - knownCostMinor : null,
              salesWithMissingCost: missingCostCount,
            }
          : {}),
      };
    });
  }

  async getShiftReport(user: AuthenticatedUser, shiftId: string) {
    const shift = await this.prisma.shift.findUnique({
      where: { id: shiftId },
      include: {
        openUser: { select: { id: true, username: true, displayName: true } },
        closeUser: { select: { id: true, username: true, displayName: true } },
      },
    });
    if (!shift) throw new NotFoundException('Shift was not found');
    if (user.role !== 'ADMIN' && shift.openedBy !== user.id) {
      throw new ForbiddenException('You can only view your own shift report');
    }

    const [sales, returns, missingCostCount, saleIds, returnIds] = await Promise.all([
      this.prisma.sale.aggregate({
        where: { shiftId },
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
      }),
      this.prisma.returnRecord.aggregate({
        where: { shiftId },
        _count: { _all: true },
        _sum: { amountMinor: true },
      }),
      user.role === 'ADMIN'
        ? this.prisma.sale.count({ where: { shiftId, costMinor: null } })
        : Promise.resolve(null),
      this.prisma.sale.findMany({ where: { shiftId }, select: { id: true } }),
      this.prisma.returnRecord.findMany({ where: { shiftId }, select: { id: true } }),
    ]);
    const grossRevenueMinor = sales._sum.totalMinor ?? 0;
    const knownCostMinor = sales._sum.costMinor
      ? toMoneyMinor(sales._sum.costMinor)
      : 0;

    return {
      id: shift.id,
      shiftNumber: shift.shiftNumber,
      shiftName: shift.shiftName,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      openingCashMinor: shift.openingCashMinor,
      cashier: shift.openUser,
      closeUser: shift.closeUser,
      salesCount: sales._count._all,
      saleIds: saleIds.map(({ id }) => id),
      grossRevenueMinor,
      returnsCount: returns._count._all,
      returnIds: returnIds.map(({ id }) => id),
      returnsAmountMinor: returns._sum.amountMinor ?? 0,
      grossProfitMinor: user.role === 'ADMIN' && missingCostCount === 0
        ? grossRevenueMinor - knownCostMinor
        : null,
      salesWithMissingCost: user.role === 'ADMIN' ? missingCostCount : null,
    };
  }

  async getSales(
    user: AuthenticatedUser,
    from?: string,
    to?: string,
    shiftId?: string,
    search?: string,
  ) {
    if (shiftId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(shiftId)) {
      throw new BadRequestException('Invalid shift identifier');
    }
    if (search && !shiftId
      && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(search)) {
      throw new BadRequestException('Search by receipt number requires a shift selection');
    }
    if (shiftId) {
      const shift = await this.prisma.shift.findUnique({
        where: { id: shiftId },
        select: { id: true, openedBy: true },
      });
      if (!shift) throw new NotFoundException('Shift was not found');
      if (user.role !== 'ADMIN' && shift.openedBy !== user.id) {
        throw new ForbiddenException('You can only view sales from your own shifts');
      }
    }
    const saleWhere: Prisma.SaleWhereInput = {
      occurredAt: parseRange(from, to),
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
      ...(shiftId ? { shiftId } : {}),
    };
    if (search) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(search)) {
        saleWhere.id = search;
      } else if (/^\d+$/.test(search) && Number.isSafeInteger(Number(search)) && Number(search) > 0) {
        saleWhere.receiptNumber = Number(search);
      } else {
        throw new BadRequestException('Search must be a receipt number or sale identifier');
      }
    }
    const sales = await this.prisma.sale.findMany({
      where: saleWhere,
      orderBy: { occurredAt: 'desc' },
      ...(shiftId || from || to || search ? {} : { take: 500 }),
      include: {
        user: { select: { displayName: true, username: true } },
        shift: { select: { shiftNumber: true, shiftName: true } },
        lines: true,
      },
    });
    if (user.role === 'ADMIN') return sales;
    return sales.map((sale) => ({
      ...Object.fromEntries(Object.entries(sale).filter(([key]) => key !== 'costMinor')),
      lines: sale.lines.map((line) =>
        Object.fromEntries(Object.entries(line).filter(([key]) => key !== 'lineCostMinor')),
      ),
    }));
  }

  async getReturns(user: AuthenticatedUser, from?: string, to?: string, shiftId?: string) {
    if (shiftId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(shiftId)) {
      throw new BadRequestException('Invalid shift identifier');
    }

    if (shiftId) {
      const shift = await this.prisma.shift.findUnique({
        where: { id: shiftId },
        select: { id: true, openedBy: true },
      });
      if (!shift) throw new NotFoundException('Shift was not found');
      if (user.role !== 'ADMIN' && shift.openedBy !== user.id) {
        throw new ForbiddenException('You can only view returns from your own shifts');
      }
    }
    return this.prisma.returnRecord.findMany({
      where: {
        occurredAt: parseRange(from, to),
        ...(shiftId ? { shiftId } : {}),
        ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
      },
      orderBy: { occurredAt: 'desc' },
      ...(shiftId || from || to ? {} : { take: 500 }),
      include: {
        user: { select: { displayName: true, username: true } },
        sale: { select: { id: true, occurredAt: true, totalMinor: true } },
        product: { select: { name: true } },
      },
    });
  }

  async getAdminReturns(user: AuthenticatedUser, rawQuery: unknown) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('Administrator access is required');
    const query = adminReturnsQuerySchema.parse(rawQuery) as AdminReturnsQuery;
    const monthRange = query.month ? cairoMonthBounds(query.month) : null;
    const parsedRange = parseRange(query.from, query.to);
    const range: Prisma.DateTimeFilter = monthRange
      ? { gte: monthRange.from, lt: monthRange.to }
      : (query.from || query.to
        ? {
          ...(query.from ? { gte: cairoBusinessDayBounds(query.from).from } : {}),
          ...(query.to ? { lt: cairoBusinessDayBounds(query.to).to } : {}),
        }
        : parsedRange) as Prisma.DateTimeFilter;
    const where: Prisma.ReturnRecordWhereInput = {
      ...(range.gte || range.lt ? { occurredAt: range } : {}),
      ...(query.reason ? { reason: { contains: query.reason, mode: 'insensitive' } } : {}),
      ...(query.amountMinor !== undefined ? { amountMinor: query.amountMinor } : {}),
      ...(query.minAmountMinor !== undefined || query.maxAmountMinor !== undefined
        ? { amountMinor: { gte: query.minAmountMinor, lte: query.maxAmountMinor } }
        : {}),
      ...(query.shiftId ? { shiftId: query.shiftId } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.saleReference ? { saleId: query.saleReference } : {}),
      ...(query.receiptNumber !== undefined ? { sale: { receiptNumber: query.receiptNumber } } : {}),
      ...(query.productName ? { product: { name: { contains: query.productName, mode: 'insensitive' } } } : {}),
    };
    const [total, aggregate, records] = await Promise.all([
      this.prisma.returnRecord.count({ where }),
      this.prisma.returnRecord.aggregate({ where, _count: { _all: true }, _sum: { amountMinor: true } }),
      this.prisma.returnRecord.findMany({
        where, orderBy: { occurredAt: 'desc' }, skip: (query.page - 1) * query.pageSize, take: query.pageSize,
        include: {
          user: { select: { id: true, displayName: true, username: true } },
          product: { select: { id: true, name: true } },
          sale: { select: { id: true, receiptNumber: true, occurredAt: true, totalMinor: true } },
          shift: { select: { id: true, shiftNumber: true, shiftName: true, openedAt: true } },
        },
      }),
    ]);
    return {
      records: records.map((record) => ({ ...record, businessDate: cairoDate(record.occurredAt) })),
      totals: { matchingReturns: aggregate._count._all, refundedAmountMinor: aggregate._sum.amountMinor ?? 0 },
      pagination: { page: query.page, pageSize: query.pageSize, total },
      expenses: { supported: false, message: 'Expenses are not modeled separately from return records.' },
    };
  }

  async resetBusinessData(user: AuthenticatedUser, rawBody: unknown) {
    if (this.resetInProgress) throw new ConflictException('Another reset is already in progress');
    const body = resetBusinessDataSchema.parse(rawBody);
    const admin = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (!admin || admin.role !== 'ADMIN' || !admin.active) throw new ForbiddenException('An active administrator is required');
    if (!(await compare(body.password, admin.passwordHash))) throw new ForbiddenException('Administrator password is incorrect');
    this.resetInProgress = true;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.syncReceipt.updateMany({
          data: { status: 'RESET', message: 'Invalidated by an administrator business-data reset' },
        });
        await tx.returnRecord.deleteMany();
        await tx.stockMovement.deleteMany();
        await tx.purchase.deleteMany();
        await tx.sale.deleteMany();
        await tx.shift.deleteMany();
        const audit = await tx.auditEvent.create({
          data: {
            actorId: user.id, action: 'BUSINESS_DATA_RESET', entityType: 'BusinessData', entityId: 'all-transactional-records',
            details: { scope: ['sales', 'receipts', 'returns', 'purchases', 'shifts', 'inventory movements'], syncReceiptsRetainedAsResetTombstones: true, configurationPreserved: true, offlineDataCleared: false, occurredAt: new Date().toISOString() },
            occurredAt: new Date(),
          },
        });
        return { reset: true, auditEventId: audit.id, preserved: ['users', 'roles', 'products', 'categories', 'suppliers', 'inventory catalog', 'settings'] };
      });
    } finally {
      this.resetInProgress = false;
    }
  }

  async getSalesReport(user: AuthenticatedUser, from: string, to: string) {
    const range = parseRange(from, to);
    const fromDate = range.gte;
    const toDate = range.lt;
    if (!fromDate || !toDate) {
      throw new BadRequestException('Both from and to dates are required');
    }
    const salesWhere: Prisma.SaleWhereInput = {
      occurredAt: range,
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
    };
    const returnWhere: Prisma.ReturnRecordWhereInput = {
      occurredAt: range,
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
    };
    const [sales, returnAggregate, productGroups, shiftGroups, dailyGroups, missingCostCount] = await Promise.all([
      this.prisma.sale.aggregate({
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
      }),
      this.prisma.returnRecord.aggregate({
        where: returnWhere,
        _sum: { amountMinor: true },
        _count: { _all: true },
      }),
      this.prisma.saleLine.groupBy({
        by: ['productId', 'productNameSnapshot'],
        where: { sale: salesWhere },
        _sum: { quantity: true, lineTotalMinor: true, lineCostMinor: true },
        _count: { _all: true, lineCostMinor: true },
        orderBy: { _sum: { lineTotalMinor: 'desc' } },
      }),
      this.prisma.sale.groupBy({
        by: ['shiftId'],
        where: salesWhere,
        _sum: { totalMinor: true },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<Array<{ date: string; sales: bigint; totalMinor: bigint }>>(Prisma.sql`
        SELECT TO_CHAR("occurredAt" AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AS "date",
               COUNT(*)::bigint AS "sales",
               COALESCE(SUM("totalMinor"), 0)::bigint AS "totalMinor"
        FROM "Sale"
        WHERE "occurredAt" >= ${fromDate} AND "occurredAt" < ${toDate}
          ${user.role === 'ADMIN' ? Prisma.empty : Prisma.sql`AND "userId" = ${user.id}::uuid`}
        GROUP BY "date"
        ORDER BY "date"
      `),
      this.prisma.sale.count({ where: { ...salesWhere, costMinor: null } }),
    ]);
    const shiftDetails = await this.prisma.shift.findMany({
      where: { id: { in: shiftGroups.map(({ shiftId }) => shiftId) } },
      select: { id: true, shiftNumber: true, shiftName: true, openedBy: true },
    });
    const shiftById = new Map(shiftDetails.map((shift) => [shift.id, shift]));
    const grossRevenueMinor = sales._sum.totalMinor ?? 0;
    const knownCostMinor = sales._sum.costMinor != null
      ? toMoneyMinor(sales._sum.costMinor)
      : 0;
    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      salesCount: sales._count._all,
      grossRevenueMinor,
      returnsCount: returnAggregate._count._all,
      returnsAmountMinor: returnAggregate._sum.amountMinor ?? 0,
      ...(user.role === 'ADMIN'
        ? {
            grossProfitMinor: missingCostCount === 0 ? grossRevenueMinor - knownCostMinor : null,
            grossMarginPercent: missingCostCount === 0 && grossRevenueMinor > 0
              ? Number((((grossRevenueMinor - knownCostMinor) / grossRevenueMinor) * 100).toFixed(2))
              : null,
            knownCostMinor: missingCostCount === 0 ? knownCostMinor : null,
            salesWithMissingCost: missingCostCount,
          }
        : {}),
      byProduct: productGroups.map((group) => ({
        productId: group.productId,
        productName: group.productNameSnapshot,
        quantity: group._sum.quantity?.toString() ?? '0',
        salesMinor: group._sum.lineTotalMinor ?? 0,
        ...(user.role === 'ADMIN'
          ? {
              grossProfitMinor: group._count.lineCostMinor !== group._count._all
                ? null
                : (group._sum.lineTotalMinor ?? 0) - toMoneyMinor(group._sum.lineCostMinor ?? new Prisma.Decimal(0)),
              grossMarginPercent: group._count.lineCostMinor !== group._count._all
                || !group._sum.lineTotalMinor
                ? null
                : Number((((group._sum.lineTotalMinor - toMoneyMinor(group._sum.lineCostMinor ?? new Prisma.Decimal(0)))
                  / group._sum.lineTotalMinor) * 100).toFixed(2)),
            }
          : {}),
      })),
      byShift: shiftGroups.map((group) => ({
        shiftId: group.shiftId,
        shiftNumber: shiftById.get(group.shiftId)?.shiftNumber ?? null,
        shiftName: shiftById.get(group.shiftId)?.shiftName ?? 'Unknown shift',
        cashierUserId: shiftById.get(group.shiftId)?.openedBy ?? null,
        salesCount: group._count._all,
        salesMinor: group._sum.totalMinor ?? 0,
      })),
      byDay: dailyGroups.map((group) => ({
        date: group.date,
        sales: Number(group.sales),
        totalMinor: Number(group.totalMinor),
      })),
    };
  }

  async getPeriodReport(user: AuthenticatedUser, kind: string, date: string) {
    let range: { from: Date; to: Date };
    try {
      if (kind === 'business-day') {
        range = cairoBusinessDayBounds(date);
      } else if (kind === 'month') {
        range = cairoMonthBounds(date);
      } else {
        throw new BadRequestException('Report period must be business-day or month');
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid report period');
    }
    return this.getSalesReport(user, range.from.toISOString(), range.to.toISOString());
  }

  async getAdminProducts() {
    return this.prisma.product.findMany({
      orderBy: { name: 'asc' },
      include: {
        category: true,
        options: { orderBy: { name: 'asc' } },
        recipe: {
          include: {
            inventoryItem: {
              select: {
                id: true,
                name: true,
                unit: true,
                quantityOnHand: true,
                averageUnitCostMinor: true,
              },
            },
          },
        },
        directInventoryItem: {
          select: { id: true, name: true, unit: true, quantityOnHand: true },
        },
      },
    });
  }

  async saveProduct(user: AuthenticatedUser, rawBody: unknown, id: string | null) {
    const body = createProductSchema.parse(rawBody);
    const baseData = {
      name: body.name,
      sku: body.sku || null,
      description: body.description || null,
      categoryId: body.categoryId || null,
      basePriceMinor: body.basePriceMinor ?? null,
      directInventoryItemId: body.directInventoryItemId || null,
      directStockQuantity: new Prisma.Decimal(body.directStockQuantity),
    };
    const options = {
      create: body.options.map(({ name, priceAdjustmentMinor }) => ({ name, priceAdjustmentMinor })),
    };
    const optionNames = body.options.map(({ name }) => name.trim().toLocaleLowerCase());
    if (new Set(optionNames).size !== optionNames.length) {
      throw new BadRequestException('Product option names must be unique');
    }
    const product = await this.prisma.$transaction(async (tx) => {
      const previous = id
        ? await tx.product.findUnique({
          where: { id },
          include: {
            options: { orderBy: { name: 'asc' } },
            recipe: { orderBy: { inventoryItemId: 'asc' } },
          },
        })
        : null;
      if (id && !previous) throw new NotFoundException('Product not found');
      const nameChanged = !previous || previous.name.trim().toLocaleLowerCase()
        !== body.name.trim().toLocaleLowerCase();
      const duplicateName = nameChanged
        ? await tx.product.findFirst({
            where: {
              name: { equals: body.name.trim(), mode: 'insensitive' },
              ...(id ? { id: { not: id } } : {}),
            },
            select: { id: true },
          })
        : null;
      if (duplicateName) {
        throw new ConflictException('A product with this name already exists');
      }
      if (body.categoryId) {
        const category = await tx.category.findUnique({ where: { id: body.categoryId } });
        if (!category) throw new BadRequestException('Selected category does not exist');
      }
      if (body.directInventoryItemId) {
        const directItem = await tx.inventoryItem.findUnique({ where: { id: body.directInventoryItemId } });
        if (!directItem?.active) throw new BadRequestException('Direct stock references an unavailable inventory item');
        if (new Prisma.Decimal(body.directStockQuantity).lte(0)) {
          throw new BadRequestException('Direct stock quantity must be greater than zero');
        }
      }
      for (const item of body.recipe) {
        const exists = await tx.inventoryItem.findUnique({
          where: { id: item.inventoryItemId },
          include: { units: true },
        });
        if (!exists || !exists.active) {
          throw new BadRequestException('A recipe references an unavailable inventory item');
        }
        if (item.unitId && !exists.units.some((unit) => unit.id === item.unitId)) {
          throw new BadRequestException('A recipe uses a unit that does not belong to its inventory item');
        }
      }
      const convertedRecipeLines = await Promise.all(body.recipe.map(async (line) => {
        const item = await tx.inventoryItem.findUnique({
          where: { id: line.inventoryItemId },
          include: { units: true },
        });
        if (!item) throw new BadRequestException('A recipe references an unavailable inventory item');
        const unit = item.units.find((candidate) =>
          line.unitId ? candidate.id === line.unitId : candidate.name === item.unit,
        );
        if (!unit) throw new BadRequestException(`The base unit for ${item.name} is not configured`);
        return {
          inventoryItemId: item.id,
          quantity: toBaseQuantity(line.quantity, unit.factorToBase),
        };
      }));
      const recipeByInventoryItem = new Map<string, Prisma.Decimal>();
      for (const line of convertedRecipeLines) {
        recipeByInventoryItem.set(
          line.inventoryItemId,
          (recipeByInventoryItem.get(line.inventoryItemId) ?? new Prisma.Decimal(0)).plus(line.quantity),
        );
      }
      const recipeLines = [...recipeByInventoryItem].map(([inventoryItemId, quantity]) => ({
        inventoryItemId,
        quantity,
      }));
      const saved = id
        ? await tx.product.update({
            where: { id },
            data: {
              ...baseData,
              options: {
                deleteMany: {},
                create: body.options.map(({ name, priceAdjustmentMinor }) => ({ name, priceAdjustmentMinor })),
              },
              recipe: {
                deleteMany: {},
                create: recipeLines,
              },
            },
          })
        : await tx.product.create({
            data: {
              ...baseData,
              options,
              recipe: { create: recipeLines },
            },
          });
      await this.audit(tx, user.id, id ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED', 'Product', saved.id, {
        ...(previous ? {
          previous: {
            name: previous.name,
            sku: previous.sku,
            description: previous.description,
            categoryId: previous.categoryId,
            basePriceMinor: previous.basePriceMinor,
            directInventoryItemId: previous.directInventoryItemId,
            directStockQuantity: previous.directStockQuantity.toString(),
            options: previous.options.map(({ name, priceAdjustmentMinor }) => ({ name, priceAdjustmentMinor })),
            recipe: previous.recipe.map(({ inventoryItemId, quantity }) => ({
              inventoryItemId,
              quantity: quantity.toString(),
            })),
          },
        } : {}),
        current: {
          name: saved.name,
          sku: saved.sku,
          description: saved.description,
          categoryId: saved.categoryId,
          basePriceMinor: saved.basePriceMinor,
          directInventoryItemId: saved.directInventoryItemId,
          directStockQuantity: saved.directStockQuantity.toString(),
          options: body.options.map(({ name, priceAdjustmentMinor }) => ({ name, priceAdjustmentMinor })),
          recipe: recipeLines.map(({ inventoryItemId, quantity }) => ({
            inventoryItemId,
            quantity: quantity.toString(),
          })),
        },
      });
      return saved;
    });
    return product;
  }

  async setProductActive(user: AuthenticatedUser, id: string, active: boolean) {
    if (typeof active !== 'boolean') throw new BadRequestException('active must be a boolean');
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.product.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('Product not found');
      const product = await tx.product.update({
        where: { id },
        data: { active },
      });
      await this.audit(tx, user.id, active ? 'PRODUCT_ACTIVATED' : 'PRODUCT_DEACTIVATED', 'Product', id, {
        previous: { active: previous.active },
        current: { active },
      });
      return product;
    });
  }

  async getCategories() {
    return this.prisma.category.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async createCategory(user: AuthenticatedUser, rawName: unknown) {
    if (typeof rawName !== 'string' || rawName.trim().length < 1 || rawName.trim().length > 100) {
      throw new BadRequestException('Category name must contain 1 to 100 characters');
    }
    return this.prisma.$transaction(async (tx) => {
      const category = await tx.category.create({ data: { name: rawName.trim() } });
      await this.audit(tx, user.id, 'CATEGORY_CREATED', 'Category', category.id, { name: category.name });
      return category;
    });
  }

  async getInventory() {
    return this.prisma.inventoryItem.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { movements: true } },
        units: { orderBy: { name: 'asc' } },
      },
    });
  }

  async createInventoryItem(user: AuthenticatedUser, rawBody: unknown) {
    const body = createInventoryItemSchema.parse(rawBody);
    const conversionNames = body.conversions.map(({ name }) => name.toLowerCase());
    if (conversionNames.includes(body.unit.toLowerCase()) || new Set(conversionNames).size !== conversionNames.length) {
      throw new BadRequestException('Conversion unit names must be unique and different from the base unit');
    }
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.inventoryItem.create({
        data: {
          name: body.name,
          sku: body.sku || null,
          unit: body.unit,
          reorderThreshold: new Prisma.Decimal(body.reorderThreshold),
          units: {
            create: [
              { name: body.unit, factorToBase: new Prisma.Decimal(1) },
              ...body.conversions.map((conversion) => ({
                name: conversion.name,
                factorToBase: new Prisma.Decimal(conversion.factorToBase),
              })),
            ],
          },
        },
      });
      await this.audit(tx, user.id, 'INVENTORY_ITEM_CREATED', 'InventoryItem', item.id, {
        name: item.name,
        unit: item.unit,
      });
      return item;
    });
  }

  async adjustInventory(user: AuthenticatedUser, rawBody: unknown) {
    const body = inventoryAdjustmentSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.inventoryItem.findUnique({ where: { id: body.inventoryItemId } });
      if (!item) throw new NotFoundException('Inventory item was not found');
      const unit = body.unitId
        ? await tx.inventoryUnit.findFirst({ where: { id: body.unitId, inventoryItemId: item.id } })
        : await tx.inventoryUnit.findFirst({ where: { inventoryItemId: item.id, name: item.unit } });
      if (!unit) throw new BadRequestException('Selected inventory unit is unavailable');
      const baseDelta = new Prisma.Decimal(body.quantityDelta).mul(unit.factorToBase);
      if (baseDelta.decimalPlaces() > 3) {
        throw new BadRequestException('Converted quantity exceeds the inventory precision of three decimal places');
      }
      const updated = await tx.inventoryItem.update({
        where: { id: item.id },
        data: { quantityOnHand: { increment: baseDelta } },
      });
      await tx.stockMovement.create({
        data: {
          inventoryItemId: item.id,
          quantityDelta: baseDelta,
          source: 'ADJUSTMENT',
          reason: body.reason,
          createdBy: user.id,
          occurredAt: new Date(),
        },
      });
      await this.audit(tx, user.id, 'INVENTORY_ADJUSTED', 'InventoryItem', item.id, {
        quantityDelta: baseDelta.toString(),
        reason: body.reason,
      });
      return updated;
    });
  }

  async getInventoryMovements(itemId?: string) {
    return this.prisma.stockMovement.findMany({
      where: itemId ? { inventoryItemId: itemId } : {},
      orderBy: { occurredAt: 'desc' },
      take: 1000,
      include: {
        inventoryItem: { select: { name: true, unit: true } },
        user: { select: { displayName: true, username: true } },
      },
    });
  }

  async getSuppliers() {
    return this.prisma.supplier.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { purchases: true } } },
    });
  }

  async createSupplier(user: AuthenticatedUser, rawBody: unknown) {
    const body = createSupplierSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.create({ data: body });
      await this.audit(tx, user.id, 'SUPPLIER_CREATED', 'Supplier', supplier.id, {
        name: supplier.name,
      });
      return supplier;
    });
  }

  async receivePurchase(user: AuthenticatedUser, rawBody: unknown) {
    const body = purchaseReceiptSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id: body.supplierId } });
      if (!supplier?.active) throw new BadRequestException('Selected supplier is unavailable');
      const lines = await Promise.all(body.lines.map(async (line) => {
        const item = await tx.inventoryItem.findUnique({
          where: { id: line.inventoryItemId },
          include: { units: true },
        });
        if (!item?.active) throw new BadRequestException('A purchase references an unavailable inventory item');
        const unit = line.unitId
          ? item.units.find((candidate) => candidate.id === line.unitId)
          : item.units.find((candidate) => candidate.name === item.unit);
        if (!unit) throw new BadRequestException(`A purchase unit for ${item.name} is unavailable`);
        return {
          inventoryItemId: item.id,
          quantity: quantityDecimal(line.quantity),
          unitNameSnapshot: unit.name,
          unitCostMinor: new Prisma.Decimal(line.unitCostMinor),
          baseQuantity: toBaseQuantity(line.quantity, unit.factorToBase),
          baseUnitCostMinor: new Prisma.Decimal(line.unitCostMinor).div(unit.factorToBase),
        };
      }));
      const purchase = await tx.purchase.create({
        data: {
          supplierId: supplier.id,
          reference: body.reference || null,
          receivedBy: user.id,
          receivedAt: new Date(body.receivedAt),
          lines: {
            create: lines,
          },
        },
        include: { lines: true },
      });

      for (const line of purchase.lines) {
        const item = await tx.inventoryItem.findUnique({ where: { id: line.inventoryItemId } });
        if (!item) throw new NotFoundException('Inventory item was not found');
        const oldQuantity = item.quantityOnHand;
        const newQuantity = oldQuantity.plus(line.baseQuantity);
        const receivedCost = line.baseUnitCostMinor;
        const nextAverage = oldQuantity.gt(0) && item.averageUnitCostMinor
          ? oldQuantity
              .mul(item.averageUnitCostMinor)
              .plus(line.baseQuantity.mul(receivedCost))
              .div(newQuantity)
          : receivedCost;
        await tx.inventoryItem.update({
          where: { id: item.id },
          data: {
            quantityOnHand: newQuantity,
            averageUnitCostMinor: nextAverage,
          },
        });
        await tx.stockMovement.create({
          data: {
            inventoryItemId: item.id,
            quantityDelta: line.baseQuantity,
            unitCostMinor: receivedCost,
            source: 'PURCHASE',
            sourceId: purchase.id,
            reason: supplier.name,
            createdBy: user.id,
            occurredAt: purchase.receivedAt,
          },
        });
      }
      await this.audit(tx, user.id, 'PURCHASE_RECEIVED', 'Purchase', purchase.id, {
        supplier: supplier.name,
        lineCount: purchase.lines.length,
      });
      return purchase;
    });
  }

  async getPurchases() {
    return this.prisma.purchase.findMany({
      orderBy: { receivedAt: 'desc' },
      take: 500,
      include: {
        supplier: { select: { name: true } },
        user: { select: { displayName: true } },
        lines: { include: { inventoryItem: { select: { name: true, unit: true } } } },
      },
    });
  }

  async getUsers() {
    return this.prisma.user.findMany({
      orderBy: [{ role: 'asc' }, { displayName: 'asc' }],
      select: publicUserSelect,
    });
  }

  async getAuditEvents() {
    return this.prisma.auditEvent.findMany({
      orderBy: { occurredAt: 'desc' },
      take: 500,
      include: { actor: { select: { username: true, displayName: true } } },
    });
  }

  async createUser(user: AuthenticatedUser, rawBody: unknown) {
    const body = createUserSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          username: body.username.toLowerCase(),
          displayName: body.displayName,
          role: body.role,
          passwordHash: await hash(body.password, 12),
        },
        select: publicUserSelect,
      });
      await this.audit(tx, user.id, 'USER_CREATED', 'User', created.id, {
        username: created.username,
        role: created.role,
      });
      return created;
    });
  }

  async setUserActive(actor: AuthenticatedUser, id: string, active: boolean) {
    if (typeof active !== 'boolean') throw new BadRequestException('active must be a boolean');
    if (actor.id === id && !active) throw new BadRequestException('You cannot deactivate your own account');
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.user.findUnique({ where: { id } });
      if (!target) throw new NotFoundException('User was not found');
      if (!active && target.role === 'ADMIN') {
        const activeAdminCount = await tx.user.count({ where: { role: 'ADMIN', active: true } });
        if (activeAdminCount <= 1) throw new BadRequestException('The last active administrator cannot be deactivated');
      }

      const updated = await tx.user.update({
        where: { id },
        data: { active },
        select: publicUserSelect,
      });
      if (!active) {
        await tx.session.deleteMany({ where: { userId: id } });
      }
      await this.audit(tx, actor.id, active ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', 'User', id, {
        username: updated.username,
      });
      return updated;
    });
  }

  async updateUser(actor: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = updateUserSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.user.findUnique({ where: { id } });
      if (!target) throw new NotFoundException('User was not found');
      if (actor.id === id && body.role === 'CASHIER') {
        throw new BadRequestException('You cannot remove administrator access from your own account');
      }
      if (target.role === 'ADMIN' && body.role === 'CASHIER') {
        const activeAdmins = await tx.user.count({ where: { role: 'ADMIN', active: true } });
        if (activeAdmins <= 1) throw new BadRequestException('The last active administrator must remain active');
      }
      const data: Prisma.UserUpdateInput = {};
      if (body.displayName) data.displayName = body.displayName;
      if (body.role) data.role = body.role;
      if (body.password) data.passwordHash = await hash(body.password, 12);
      const updated = await tx.user.update({
        where: { id },
        data,
        select: publicUserSelect,
      });
      if (body.password || body.role) {
        await tx.session.deleteMany({ where: { userId: id } });
      }
      await this.audit(tx, actor.id, 'USER_UPDATED', 'User', id, {
        username: updated.username,
        changedFields: Object.keys(body).filter((key) => key !== 'password'),
        passwordReset: Boolean(body.password),
      });
      return updated;
    });
  }

  async sync(user: AuthenticatedUser, rawEvents: unknown[]): Promise<{
    results: Array<{
      eventId: string;
      status: 'SYNCED' | 'CONFLICT';
      message?: string;
      receiptNumber?: number;
    }>;
  }> {
    if (this.resetInProgress) throw new ConflictException('Business-data reset is in progress; retry synchronization afterward');
    const events = rawEvents.map((event) => syncEventSchema.parse(event));
    const results: Array<{
      eventId: string;
      status: 'SYNCED' | 'CONFLICT';
      message?: string;
      receiptNumber?: number;
    }> = [];
    for (const event of events) {
      if (event.actorId !== user.id) {
        throw new ForbiddenException('Sign in as the cashier who recorded these offline records before synchronizing');
      }
      const prior = await this.prisma.syncReceipt.findUnique({ where: { eventId: event.eventId } });
      if (prior && prior.userId !== user.id) {
        throw new ForbiddenException('This synchronization event belongs to another account');
      }
      if (prior?.status === 'RESET') {
        results.push({
          eventId: event.eventId,
          status: 'CONFLICT',
          message: 'This offline event was invalidated by an administrator reset and must not be re-imported',
        });
        continue;
      }
      if (prior?.status === 'SYNCED') {
        const existingSale = event.type === 'SALE'
          ? await this.prisma.sale.findUnique({
              where: { id: event.payload.id },
              select: { receiptNumber: true },
            })
          : null;
        results.push({
          eventId: event.eventId,
          status: 'SYNCED',
          ...(existingSale ? { receiptNumber: existingSale.receiptNumber } : {}),
        });
        await this.backupAfterSyncEvent(event, 'SYNCED');
        continue;
      }
      try {
        const receiptNumber = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw<Array<{ lockAcquired: boolean }>>(Prisma.sql`
            SELECT pg_advisory_xact_lock(hashtextextended(${event.eventId}, 0)) IS NULL AS "lockAcquired"
          `);
          const transactionPrior = await tx.syncReceipt.findUnique({
            where: { eventId: event.eventId },
          });
          if (transactionPrior && transactionPrior.userId !== user.id) {
            throw new ForbiddenException('This synchronization event belongs to another account');
          }
          if (transactionPrior?.status === 'RESET') {
            throw new ConflictException('This offline event was invalidated by an administrator reset and must not be re-imported');
          }
          if (transactionPrior?.status === 'SYNCED') {
            if (event.type !== 'SALE') return undefined;
            const existing = await tx.sale.findUnique({
              where: { id: event.payload.id },
              select: { receiptNumber: true },
            });
            return existing?.receiptNumber;
          }
          const assignedReceiptNumber = await this.applySyncEvent(tx, user, event);
          await tx.syncReceipt.upsert({
            where: { eventId: event.eventId },
            create: {
              eventId: event.eventId,
              userId: user.id,
              eventType: event.type,
              status: 'SYNCED',
            },
            update: { status: 'SYNCED', message: null, recordedAt: new Date() },
          });
          return assignedReceiptNumber;
        });
        results.push({
          eventId: event.eventId,
          status: 'SYNCED',
          ...(receiptNumber === undefined ? {} : { receiptNumber }),
        });
      } catch (error) {
        let syncError = error;
        if (event.type === 'SHIFT_OPEN' && isUniqueConstraintViolation(error)) {
          const committedEvent = await this.prisma.syncReceipt.findUnique({
            where: { eventId: event.eventId },
          });
          if (committedEvent?.status === 'SYNCED') {
            results.push({ eventId: event.eventId, status: 'SYNCED' });
            await this.backupAfterSyncEvent(event, 'SYNCED');
            continue;
          }
          const activeShift = await this.prisma.shift.findFirst({
            where: { closedAt: null },
            select: { id: true },
          });
          if (activeShift && activeShift.id !== event.payload.id) {
            syncError = new ConflictException('Another shift is active. Close it before opening a new shift.');
          }
        }
        if (!(syncError instanceof ConflictException || syncError instanceof BadRequestException || syncError instanceof NotFoundException)) {
          throw error;
        }
        const message = syncError.message;
        await this.prisma.syncReceipt.upsert({
          where: { eventId: event.eventId },
          create: {
            eventId: event.eventId,
            userId: user.id,
            eventType: event.type,
            status: 'CONFLICT',
            message,
          },
          update: { status: 'CONFLICT', message, recordedAt: new Date() },
        });
        results.push({ eventId: event.eventId, status: 'CONFLICT', message });
      }
      const currentResult = results[results.length - 1];
      if (currentResult?.eventId === event.eventId) {
        await this.backupAfterSyncEvent(event, currentResult.status);
      }
    }
    return { results };
  }

  private async backupAfterSyncEvent(
    event: SyncEvent,
    status: 'SYNCED' | 'CONFLICT',
  ): Promise<void> {
    if (status !== 'SYNCED' || (event.type !== 'SHIFT_OPEN' && event.type !== 'SHIFT_CLOSE')) return;
    try {
      await this.shiftBackupRunner(event.type, event.payload.id);
    } catch (error) {
      console.error(`Automatic backup failed after ${event.type} for shift ${event.payload.id}:`, error);
    }
  }

  private async applySyncEvent(tx: TransactionClient, user: AuthenticatedUser, event: SyncEvent): Promise<number | undefined> {
    if (event.type === 'SHIFT_OPEN') {
      const existing = await tx.shift.findUnique({ where: { id: event.payload.id } });
      if (existing) {
        if (existing.openedBy !== user.id) throw new ConflictException('Shift identity belongs to another cashier');
        return;
      }
      if (user.role !== 'CASHIER') throw new ConflictException('Only cashier accounts can open a shift');
      const active = await tx.shift.findFirst({ where: { closedAt: null } });
      if (active) throw new ConflictException('Another shift is active. Close it before opening a new shift.');
      await tx.shift.create({
        data: {
          id: event.payload.id,
          shiftName: user.displayName,
          openedBy: user.id,
          openedAt: new Date(event.occurredAt),
          openingCashMinor: event.payload.openingCashMinor,
          openingNote: event.payload.openingNote,
        },
      });
      await this.audit(tx, user.id, 'SHIFT_OPENED', 'Shift', event.payload.id);
      return;
    }

    if (event.type === 'SHIFT_CLOSE') {
      const shift = await tx.shift.findUnique({ where: { id: event.payload.id } });
      if (!shift) throw new NotFoundException('The shift to close was not found');
      if (shift.closedAt) return;
      if (user.role !== 'ADMIN' && shift.openedBy !== user.id) {
        throw new ConflictException('You can only close your own shift');
      }
      await tx.shift.update({
        where: { id: shift.id },
        data: {
          closedAt: new Date(event.occurredAt),
          closedBy: user.id,
          closingNote: event.payload.note,
        },
      });
      await this.audit(tx, user.id, 'SHIFT_CLOSED', 'Shift', shift.id);
      return;
    }

    if (event.type === 'SALE') {
      const existing = await tx.sale.findUnique({ where: { id: event.payload.id } });
      if (existing) {
        if (existing.userId !== user.id) throw new ConflictException('Sale identity belongs to another cashier');
        return existing.receiptNumber;
      }
      if (user.role !== 'CASHIER') throw new ConflictException('Only cashier accounts can complete sales');
      const shift = await tx.shift.findUnique({ where: { id: event.payload.shiftId } });
      if (!shift || shift.closedAt || shift.openedBy !== user.id) {
        throw new ConflictException('The sale requires your currently open shift');
      }
      const lines: Array<{
        productId: string;
        productNameSnapshot: string;
        optionNameSnapshot: string | null;
        quantity: Prisma.Decimal;
        unitPriceMinor: number;
        lineTotalMinor: number;
        lineCostMinor: Prisma.Decimal | null;
      }> = [];
      const movements = new Map<string, { quantity: Prisma.Decimal; cost: Prisma.Decimal | null }>();
      let totalMinor = 0;
      let totalCostMinor = new Prisma.Decimal(0);
      let allCostsKnown = true;

      for (const input of event.payload.lines) {
        const quantity = quantityDecimal(input.quantity);
        const product = await tx.product.findUnique({
          where: { id: input.productId },
          include: {
            options: { where: { active: true } },
            recipe: { include: { inventoryItem: true } },
            directInventoryItem: true,
          },
        });
        if (!product?.active) throw new ConflictException('A product in this sale is no longer available');
        const selectedOption = input.optionId
          ? product.options.find((option) => option.id === input.optionId)
          : undefined;
        if (input.optionId && !selectedOption) {
          throw new ConflictException(`An option for ${product.name} is no longer available`);
        }
        if (product.basePriceMinor === null) {
          throw new ConflictException(`A price for ${product.name} has not been configured`);
        }
        const unitPriceMinor = product.basePriceMinor + (selectedOption?.priceAdjustmentMinor ?? 0);
        if (unitPriceMinor < 0 || input.cachedUnitPriceMinor !== unitPriceMinor) {
          throw new ConflictException(`The price for ${product.name} changed while the device was offline`);
        }
        const lineTotalMinor = toMoneyMinor(new Prisma.Decimal(unitPriceMinor).mul(quantity));
        totalMinor += lineTotalMinor;

        let productCostMinor = new Prisma.Decimal(0);
        let productCostKnown = true;
        for (const recipeLine of product.recipe) {
          const itemCost = recipeLine.inventoryItem.averageUnitCostMinor;
          if (itemCost === null) {
            productCostKnown = false;
          } else {
            productCostMinor = productCostMinor.plus(recipeLine.quantity.mul(itemCost));
          }
          const movement = movements.get(recipeLine.inventoryItemId) ?? {
            quantity: new Prisma.Decimal(0),
            cost: itemCost,
          };
          movement.quantity = movement.quantity.plus(recipeLine.quantity.mul(quantity));
          if (movement.cost === null || itemCost === null) movement.cost = null;
          movements.set(recipeLine.inventoryItemId, movement);
        }
        if (product.directInventoryItem) {
          const item = product.directInventoryItem;
          const itemCost = item.averageUnitCostMinor;
          if (itemCost === null) {
            productCostKnown = false;
          } else {
            productCostMinor = productCostMinor.plus(product.directStockQuantity.mul(itemCost));
          }
          const movement = movements.get(item.id) ?? {
            quantity: new Prisma.Decimal(0),
            cost: itemCost,
          };
          movement.quantity = movement.quantity.plus(product.directStockQuantity.mul(quantity));
          if (movement.cost === null || itemCost === null) movement.cost = null;
          movements.set(item.id, movement);
        }
        const lineCostMinor = productCostKnown ? productCostMinor.mul(quantity) : null;
        if (lineCostMinor === null) allCostsKnown = false;
        else totalCostMinor = totalCostMinor.plus(lineCostMinor);

        lines.push({
          productId: product.id,
          productNameSnapshot: product.name,
          optionNameSnapshot: selectedOption?.name ?? null,
          quantity,
          unitPriceMinor,
          lineTotalMinor,
          lineCostMinor,
        });
      }
      if (!Number.isSafeInteger(totalMinor) || totalMinor > 2_000_000_000) {
        throw new BadRequestException('Sale total exceeds the supported amount');
      }
      const [sequence] = await tx.$queryRaw<Array<{ nextNumber: number }>>(Prisma.sql`
        INSERT INTO "ReceiptSequence" ("shiftId", "nextNumber")
        VALUES (${shift.id}::uuid, 2)
        ON CONFLICT ("shiftId")
        DO UPDATE SET "nextNumber" = "ReceiptSequence"."nextNumber" + 1
        RETURNING "nextNumber"
      `);
      if (!sequence || !Number.isSafeInteger(sequence.nextNumber) || sequence.nextNumber < 2) {
        throw new Error('Could not allocate a unique receipt number for this shift');
      }
      const receiptNumber = sequence.nextNumber - 1;
      const sale = await tx.sale.create({
        data: {
          id: event.payload.id,
          receiptNumber,
          orderType: event.payload.orderType,
          paymentMethod: event.payload.paymentMethod ?? null,
          customerName: event.payload.customerName,
          occurredAt: new Date(event.occurredAt),
          totalMinor,
          costMinor: allCostsKnown ? totalCostMinor : null,
          shiftId: shift.id,
          userId: user.id,
          lines: { create: lines },
        },
      });

      for (const [inventoryItemId, movement] of movements) {
        await tx.inventoryItem.update({
          where: { id: inventoryItemId },
          data: { quantityOnHand: { decrement: movement.quantity } },
        });
        await tx.stockMovement.create({
          data: {
            inventoryItemId,
            quantityDelta: movement.quantity.negated(),
            unitCostMinor: movement.cost,
            source: 'SALE',
            sourceId: sale.id,
            reason: `Sale ${sale.id}`,
            createdBy: user.id,
            occurredAt: sale.occurredAt,
          },
        });
      }
      await this.audit(tx, user.id, 'SALE_COMPLETED', 'Sale', sale.id, {
        totalMinor,
        orderType: sale.orderType,
        paymentMethod: sale.paymentMethod,
        customerName: sale.customerName,
        receiptNumber,
      });
      return receiptNumber;
    }

    const existing = await tx.returnRecord.findUnique({ where: { id: event.payload.id } });
    if (existing) {
      if (existing.userId !== user.id) throw new ConflictException('Return identity belongs to another cashier');
      return;
    }
    if (user.role !== 'CASHIER' && user.role !== 'ADMIN') {
      throw new ConflictException('Only administrators and cashiers can record a return');
    }
    const activeShift = event.payload.shiftId
      ? await tx.shift.findUnique({ where: { id: event.payload.shiftId } })
      : null;
    if (event.payload.shiftId && (!activeShift || activeShift.closedAt || activeShift.openedBy !== user.id)) {
      throw new ConflictException('The return must be linked to your active shift');
    }
    if (event.payload.saleId) {
      const sale = await tx.sale.findUnique({
        where: { id: event.payload.saleId },
        include: { lines: true },
      });
      if (!sale) throw new ConflictException('The referenced sale is unavailable');
      if (!event.payload.saleLineId || !event.payload.returnedQuantity) {
        throw new ConflictException('A sale-linked return requires a sale line and returned quantity');
      }
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "SaleLine" WHERE "id" = ${event.payload.saleLineId}::uuid FOR UPDATE
      `);
      const line = sale.lines.find((candidate) => candidate.id === event.payload.saleLineId);
      if (!line || (event.payload.productId && line.productId !== event.payload.productId)) {
        throw new ConflictException('The selected sale line was not part of the referenced sale');
      }
      const requestedQuantity = new Prisma.Decimal(event.payload.returnedQuantity);
      const priorReturns = await tx.returnRecord.aggregate({
        where: { saleLineId: line.id },
        _sum: { returnedQuantity: true, amountMinor: true },
      });
      const returnedQuantity = new Prisma.Decimal(priorReturns._sum.returnedQuantity ?? 0);
      const remainingQuantity = line.quantity.minus(returnedQuantity);
      const remainingAmount = line.lineTotalMinor - (priorReturns._sum.amountMinor ?? 0);
      if (requestedQuantity.lte(0) || requestedQuantity.gt(remainingQuantity)) {
        throw new ConflictException(`Return quantity exceeds the remaining refundable quantity (${remainingQuantity.toString()})`);
      }
      if (event.payload.amountMinor > remainingAmount) {
        throw new ConflictException(`Return amount exceeds the remaining refundable amount (${remainingAmount} minor units)`);
      }
    }
    const returned = await tx.returnRecord.create({
      data: {
        id: event.payload.id,
        amountMinor: event.payload.amountMinor,
        returnedQuantity: event.payload.returnedQuantity ? new Prisma.Decimal(event.payload.returnedQuantity) : null,
        reason: event.payload.reason,
        saleId: event.payload.saleId ?? null,
        saleLineId: event.payload.saleLineId ?? null,
        productId: event.payload.productId ?? null,
        shiftId: event.payload.shiftId ?? null,
        userId: user.id,
        occurredAt: new Date(event.occurredAt),
      },
    });
    await this.audit(tx, user.id, 'RETURN_RECORDED', 'ReturnRecord', returned.id, {
      amountMinor: returned.amountMinor,
      saleId: returned.saleId,
      saleLineId: returned.saleLineId,
      returnedQuantity: returned.returnedQuantity?.toString() ?? null,
    });
  }

  private async audit(
    tx: TransactionClient,
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    details?: Prisma.InputJsonValue,
  ): Promise<void> {
    await tx.auditEvent.create({
      data: {
        actorId,
        action,
        entityType,
        entityId,
        details,
        occurredAt: new Date(),
      },
    });
  }
}
