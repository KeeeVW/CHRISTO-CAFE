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
  inventoryHistoryQuerySchema,
  purchaseReceiptSchema,
  purchasesQuerySchema,
  resetBusinessDataSchema,
  simpleInventoryItemSchema,
  stockMovementSchema,
  syncEventSchema,
  updateInventoryItemSchema,
  updateSupplierSchema,
  updateUserSchema,
  type SyncEvent,
} from '@christo-cafe/contracts';
import {
  cairoBusinessDayBounds,
  cairoCalendarMonth,
  cairoDate,
  cairoMonthBounds,
} from '@christo-cafe/contracts';
import { minor } from './finance';
import { readTableCount } from './settings';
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
  // Hosted deployments have no local disk or PowerShell; the database provider keeps the backups.
  if (process.env.VERCEL) return;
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
    ...(process.env.CHRISTO_CAFE_ENV_FILE ? ['-EnvironmentFile', process.env.CHRISTO_CAFE_ENV_FILE] : []),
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
  /** Background backups still running (tests wait for them). */
  readonly pendingBackups = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SHIFT_BACKUP_RUNNER) private readonly shiftBackupRunner: ShiftBackupRunner = runShiftBackup,
  ) {}

  private tableCount(tx: TransactionClient): Promise<number> {
    return readTableCount(tx);
  }

  /** Stock items that are out or at/below their reorder level, for administrators and cashiers. */
  async getLowStock() {
    const items = await this.prisma.inventoryItem.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, category: true, unit: true, quantityOnHand: true, reorderThreshold: true },
    });
    return items
      .filter((item) => item.quantityOnHand.lte(0) || (item.reorderThreshold.gt(0) && item.quantityOnHand.lte(item.reorderThreshold)))
      .map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category,
        unit: item.unit,
        quantityOnHand: item.quantityOnHand.toString(),
        reorderThreshold: item.reorderThreshold.toString(),
        status: item.quantityOnHand.lte(0) ? 'OUT' as const : 'LOW' as const,
      }))
      .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'OUT' ? -1 : 1));
  }

  /**
   * Server time plus a warning when the computer clock looks wrong: records exist with a time
   * later than "now", which happens when the Windows clock was moved backwards.
   */
  async getSystemStatus(now = new Date()) {
    const [sale, shift] = await Promise.all([
      this.prisma.sale.aggregate({ _max: { occurredAt: true } }),
      this.prisma.shift.aggregate({ _max: { openedAt: true } }),
    ]);
    const latest = [sale._max.occurredAt, shift._max.openedAt]
      .filter((value): value is Date => value instanceof Date)
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const clockBehindMinutes = latest ? Math.floor((latest.getTime() - now.getTime()) / 60_000) : 0;
    return {
      serverTime: now.toISOString(),
      latestRecordAt: latest?.toISOString() ?? null,
      clockWarning: clockBehindMinutes > 5,
      clockBehindMinutes: Math.max(0, clockBehindMinutes),
    };
  }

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
        ...(user.role === 'ADMIN' ? { grossProfitMinor: 0, salesWithMissingCost: 0 } : {}),
        topProducts: [],
      };
    }
    const salesWhere: Prisma.SaleWhereInput = {
      ...period,
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
    };
    const [sales, products, missingCostCount] = await Promise.all([
      this.prisma.sale.aggregate({
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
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
      ...(user.role === 'ADMIN'
        ? {
            grossProfitMinor: salesTotalMinor - knownCostMinor,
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

  async getShifts(user: AuthenticatedUser, limit = 300) {
    const shifts = await this.prisma.shift.findMany({
      where: user.role === 'ADMIN' ? {} : { openedBy: user.id },
      orderBy: { openedAt: 'desc' },
      // The most recent shifts; older ones stay in the reports and the monthly Excel files.
      take: Math.min(Math.max(1, limit), 2000),
      include: {
        openUser: { select: { id: true, username: true, displayName: true } },
        closeUser: { select: { id: true, username: true, displayName: true } },
        _count: { select: { sales: true } },
      },
    });
    const shiftIds = shifts.map((shift) => shift.id);
    const [sales, missingCostSales] = await Promise.all([
      this.prisma.sale.groupBy({
        by: ['shiftId'],
        where: { shiftId: { in: shiftIds } },
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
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
    const missingCostsByShift = new Map(missingCostSales.map((record) => [record.shiftId, record._count._all]));
    return shifts.map((shift) => {
      const shiftSales = salesByShift.get(shift.id);
      const missingCostCount = missingCostsByShift.get(shift.id) ?? 0;
      const salesTotalMinor = shiftSales?._sum.totalMinor ?? 0;
      const knownCostMinor = shiftSales?._sum.costMinor != null
        ? toMoneyMinor(shiftSales._sum.costMinor)
        : 0;
      return {
        ...shift,
        salesCount: shiftSales?._count._all ?? 0,
        salesTotalMinor,
        ...(user.role === 'ADMIN'
          ? {
              grossProfitMinor: salesTotalMinor - knownCostMinor,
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

    const [sales, missingCostCount, saleIds, expenses] = await Promise.all([
      this.prisma.sale.aggregate({
        where: { shiftId },
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
      }),
      user.role === 'ADMIN'
        ? this.prisma.sale.count({ where: { shiftId, costMinor: null } })
        : Promise.resolve(null),
      this.prisma.sale.findMany({ where: { shiftId }, select: { id: true } }),
      user.role === 'ADMIN'
        ? this.prisma.expense.aggregate({ where: { shiftId, deletedAt: null }, _count: { _all: true }, _sum: { amountMinor: true } })
        : Promise.resolve(null),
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
      ...(expenses ? { expensesCount: expenses._count._all, expensesMinor: expenses._sum.amountMinor ?? 0 } : {}),
      grossProfitMinor: user.role === 'ADMIN' ? grossRevenueMinor - knownCostMinor : null,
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
        await tx.expense.deleteMany();
        await tx.stockMovement.deleteMany();
        await tx.purchase.deleteMany();
        await tx.sale.deleteMany();
        await tx.shift.deleteMany();
        const audit = await tx.auditEvent.create({
          data: {
            actorId: user.id, action: 'BUSINESS_DATA_RESET', entityType: 'BusinessData', entityId: 'all-transactional-records',
            details: { scope: ['sales', 'receipts', 'legacy returns', 'expenses', 'purchases', 'shifts', 'inventory movements'], syncReceiptsRetainedAsResetTombstones: true, configurationPreserved: true, offlineDataCleared: false, occurredAt: new Date().toISOString() },
            occurredAt: new Date(),
          },
        });
        return { reset: true, auditEventId: audit.id, preserved: ['users', 'roles', 'products', 'categories', 'expense categories', 'suppliers', 'inventory catalog', 'settings'] };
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
    const [sales, productGroups, shiftGroups, dailyGroups, missingCostCount] = await Promise.all([
      this.prisma.sale.aggregate({
        where: salesWhere,
        _count: { _all: true },
        _sum: { totalMinor: true, costMinor: true },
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
        SELECT TO_CHAR(("occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AS "date",
               COUNT(*)::bigint AS "sales",
               COALESCE(SUM("totalMinor"), 0)::bigint AS "totalMinor"
        FROM "Sale"
        WHERE "occurredAt" >= (${fromDate.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND "occurredAt" < (${toDate.toISOString()}::timestamptz AT TIME ZONE 'UTC')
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
      ...(user.role === 'ADMIN'
        ? {
            grossProfitMinor: grossRevenueMinor - knownCostMinor,
            grossMarginPercent: grossRevenueMinor > 0
              ? Number((((grossRevenueMinor - knownCostMinor) / grossRevenueMinor) * 100).toFixed(2))
              : null,
            knownCostMinor,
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
              grossProfitMinor: (group._sum.lineTotalMinor ?? 0) - toMoneyMinor(group._sum.lineCostMinor ?? new Prisma.Decimal(0)),
              grossMarginPercent: !group._sum.lineTotalMinor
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
          select: { id: true, name: true, unit: true, quantityOnHand: true, averageUnitCostMinor: true },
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
      // Options keep their identity when edited (open bills and carts refer to them).
      const previousOptions = previous?.options ?? [];
      const keptOptions = body.options.map((option) => {
        const match = previousOptions.find((candidate) => candidate.id === option.id)
          ?? previousOptions.find((candidate) => candidate.name.trim().toLocaleLowerCase() === option.name.trim().toLocaleLowerCase());
        return { ...option, existingId: match?.id };
      });
      const keptIds = new Set(keptOptions.map((option) => option.existingId).filter((value): value is string => Boolean(value)));
      if (id) {
        await tx.productOption.deleteMany({ where: { productId: id, id: { notIn: [...keptIds] } } });
        // Rename in two steps so swapping two option names cannot hit the unique (product, name) index.
        for (const option of keptOptions) {
          if (option.existingId) {
            await tx.productOption.update({ where: { id: option.existingId }, data: { name: `__renaming__${option.existingId}` } });
          }
        }
        for (const option of keptOptions) {
          if (option.existingId) {
            await tx.productOption.update({
              where: { id: option.existingId },
              data: { name: option.name, priceAdjustmentMinor: option.priceAdjustmentMinor, active: true },
            });
          }
        }
      }
      const saved = id
        ? await tx.product.update({
            where: { id },
            data: {
              ...baseData,
              options: {
                create: keptOptions
                  .filter((option) => !option.existingId)
                  .map(({ name, priceAdjustmentMinor }) => ({ name, priceAdjustmentMinor })),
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
    const items = await this.prisma.inventoryItem.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { movements: true } },
        units: { orderBy: { name: 'asc' } },
      },
    });
    const lastMovements = items.length
      ? await this.prisma.stockMovement.groupBy({
          by: ['inventoryItemId'],
          where: { inventoryItemId: { in: items.map((item) => item.id) } },
          _max: { occurredAt: true },
        })
      : [];
    const lastMovementMap = new Map(lastMovements.map((row) => [row.inventoryItemId, row._max.occurredAt]));
    return items.map((item) => {
      const quantity = item.quantityOnHand;
      const status = quantity.lte(0) ? 'OUT' : quantity.lte(item.reorderThreshold) ? 'LOW' : 'OK';
      const lastMovementAt = lastMovementMap.get(item.id) ?? null;
      return {
        ...item,
        status,
        // Value of stock on hand at the weighted-average purchase price; null when no price is known.
        totalValueMinor: item.averageUnitCostMinor && quantity.gt(0) ? minor(quantity.mul(item.averageUnitCostMinor)) : (quantity.lte(0) ? 0 : null),
        lastUpdatedAt: lastMovementAt && lastMovementAt > item.updatedAt ? lastMovementAt : item.updatedAt,
      };
    });
  }

  /** V2 simple stock item: name, category, unit, opening quantity and unit price. */
  async createSimpleInventoryItem(user: AuthenticatedUser, rawBody: unknown) {
    const body = simpleInventoryItemSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const duplicate = await tx.inventoryItem.findFirst({
        where: { active: true, name: { equals: body.name, mode: 'insensitive' } },
        select: { id: true },
      });
      if (duplicate) throw new ConflictException('A stock item with this name already exists');
      const quantity = new Prisma.Decimal(body.quantity);
      const unitCost = body.unitCostMinor === undefined || body.unitCostMinor === null ? null : new Prisma.Decimal(body.unitCostMinor);
      const item = await tx.inventoryItem.create({
        data: {
          name: body.name,
          category: body.category || null,
          notes: body.notes || null,
          unit: body.unit,
          reorderThreshold: new Prisma.Decimal(body.reorderThreshold),
          quantityOnHand: quantity,
          averageUnitCostMinor: unitCost,
          units: { create: [{ name: body.unit, factorToBase: new Prisma.Decimal(1) }] },
        },
        include: { units: true },
      });
      if (quantity.gt(0)) {
        await tx.stockMovement.create({
          data: {
            inventoryItemId: item.id,
            quantityDelta: quantity,
            unitCostMinor: unitCost,
            source: 'STOCK_IN',
            reason: 'Opening stock',
            createdBy: user.id,
            occurredAt: new Date(),
          },
        });
      }
      await this.audit(tx, user.id, 'INVENTORY_ITEM_CREATED', 'InventoryItem', item.id, {
        name: item.name,
        unit: item.unit,
        category: item.category,
        openingQuantity: quantity.toString(),
        unitCostMinor: unitCost?.toString() ?? null,
      });
      return item;
    });
  }

  async updateInventoryItem(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = updateInventoryItemSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.inventoryItem.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('Inventory item was not found');
      if (body.name && body.name.toLowerCase() !== previous.name.toLowerCase()) {
        const duplicate = await tx.inventoryItem.findFirst({
          where: { id: { not: id }, active: true, name: { equals: body.name, mode: 'insensitive' } },
          select: { id: true },
        });
        if (duplicate) throw new ConflictException('A stock item with this name already exists');
      }
      if (body.active === false) {
        const usedBy = await tx.product.count({
          where: { active: true, OR: [{ directInventoryItemId: id }, { recipe: { some: { inventoryItemId: id } } }] },
        });
        if (usedBy > 0) throw new ConflictException(`This item is used by ${usedBy} active product(s). Remove it from their recipes first.`);
      }
      const item = await tx.inventoryItem.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.category !== undefined ? { category: body.category || null } : {}),
          ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
          ...(body.reorderThreshold !== undefined ? { reorderThreshold: new Prisma.Decimal(body.reorderThreshold) } : {}),
          ...(body.unitCostMinor !== undefined
            ? { averageUnitCostMinor: body.unitCostMinor === null ? null : new Prisma.Decimal(body.unitCostMinor) }
            : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
        },
      });
      await this.audit(tx, user.id, 'INVENTORY_ITEM_UPDATED', 'InventoryItem', id, {
        previous: { name: previous.name, category: previous.category, notes: previous.notes, reorderThreshold: previous.reorderThreshold.toString(), unitCostMinor: previous.averageUnitCostMinor?.toString() ?? null, active: previous.active },
        current: { name: item.name, category: item.category, notes: item.notes, reorderThreshold: item.reorderThreshold.toString(), unitCostMinor: item.averageUnitCostMinor?.toString() ?? null, active: item.active },
      });
      return item;
    });
  }

  /**
   * Stock In adds stock (a unit price updates the weighted-average cost, like a purchase).
   * Stock Out removes stock (waste, staff use). Adjustment sets the counted quantity.
   */
  async recordStockMovement(user: AuthenticatedUser, rawBody: unknown) {
    const body = stockMovementSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "InventoryItem" WHERE "id" = ${body.inventoryItemId}::uuid FOR UPDATE`);
      const item = await tx.inventoryItem.findUnique({ where: { id: body.inventoryItemId }, include: { units: true } });
      if (!item?.active) throw new NotFoundException('Inventory item was not found');
      const unit = body.unitId
        ? item.units.find((candidate) => candidate.id === body.unitId)
        : item.units.find((candidate) => candidate.name === item.unit);
      if (!unit) throw new BadRequestException('Selected inventory unit is unavailable');
      const entered = new Prisma.Decimal(body.quantity);
      if (body.type !== 'ADJUSTMENT' && entered.lte(0)) throw new BadRequestException('Quantity must be greater than zero');
      const baseQuantity = entered.mul(unit.factorToBase);
      if (baseQuantity.decimalPlaces() > 3) {
        throw new BadRequestException('Converted quantity exceeds the inventory precision of three decimal places');
      }
      let delta: Prisma.Decimal;
      let nextAverage = item.averageUnitCostMinor;
      let movementCost = item.averageUnitCostMinor;
      if (body.type === 'STOCK_IN') {
        delta = baseQuantity;
        if (body.unitCostMinor !== undefined && body.unitCostMinor !== null) {
          const receivedCost = new Prisma.Decimal(body.unitCostMinor).div(unit.factorToBase);
          movementCost = receivedCost;
          const newQuantity = item.quantityOnHand.plus(delta);
          nextAverage = item.quantityOnHand.gt(0) && item.averageUnitCostMinor && newQuantity.gt(0)
            ? item.quantityOnHand.mul(item.averageUnitCostMinor).plus(delta.mul(receivedCost)).div(newQuantity)
            : receivedCost;
        }
      } else if (body.type === 'STOCK_OUT') {
        delta = baseQuantity.negated();
        if (item.quantityOnHand.plus(delta).lt(0)) {
          throw new BadRequestException(`Only ${item.quantityOnHand.toString()} ${item.unit} of ${item.name} is in stock`);
        }
      } else {
        if (baseQuantity.lt(0)) throw new BadRequestException('The counted quantity cannot be negative');
        delta = baseQuantity.minus(item.quantityOnHand);
        if (delta.isZero()) throw new BadRequestException('The counted quantity equals the current quantity; nothing to adjust');
      }
      const updated = await tx.inventoryItem.update({
        where: { id: item.id },
        data: { quantityOnHand: { increment: delta }, averageUnitCostMinor: nextAverage },
      });
      const movement = await tx.stockMovement.create({
        data: {
          inventoryItemId: item.id,
          quantityDelta: delta,
          unitCostMinor: movementCost,
          source: body.type,
          reason: body.notes || (body.type === 'ADJUSTMENT' ? `Counted ${baseQuantity.toString()} ${item.unit}` : null),
          createdBy: user.id,
          occurredAt: new Date(),
        },
      });
      await this.audit(tx, user.id, `INVENTORY_${body.type}`, 'InventoryItem', item.id, {
        movementId: movement.id,
        quantityDelta: delta.toString(),
        previousQuantity: item.quantityOnHand.toString(),
        currentQuantity: updated.quantityOnHand.toString(),
        unitCostMinor: movementCost?.toString() ?? null,
        notes: body.notes ?? null,
      });
      return { item: updated, movement };
    });
  }

  async getInventoryHistory(rawQuery: unknown) {
    const query = inventoryHistoryQuerySchema.parse(rawQuery);
    const where: Prisma.StockMovementWhereInput = {
      ...(query.itemId ? { inventoryItemId: query.itemId } : {}),
      ...(query.type ? { source: query.type } : {}),
      ...(query.from || query.to
        ? { occurredAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } }
        : {}),
    };
    const [total, records] = await Promise.all([
      this.prisma.stockMovement.count({ where }),
      this.prisma.stockMovement.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          inventoryItem: { select: { id: true, name: true, unit: true, category: true } },
          user: { select: { displayName: true, username: true } },
        },
      }),
    ]);
    return {
      records: records.map((record) => ({
        ...record,
        valueMinor: record.unitCostMinor ? minor(record.quantityDelta.abs().mul(record.unitCostMinor)) : null,
      })),
      pagination: { page: query.page, pageSize: query.pageSize, total },
    };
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

  async getSuppliers(search?: string) {
    const term = search?.trim().slice(0, 160);
    const suppliers = await this.prisma.supplier.findMany({
      where: term
        ? {
            OR: [
              { name: { contains: term, mode: 'insensitive' } },
              { phone: { contains: term, mode: 'insensitive' } },
              { email: { contains: term, mode: 'insensitive' } },
              { notes: { contains: term, mode: 'insensitive' } },
              { suppliedItems: { contains: term, mode: 'insensitive' } },
              { purchases: { some: { reference: { contains: term, mode: 'insensitive' } } } },
              { purchases: { some: { lines: { some: { inventoryItem: { name: { contains: term, mode: 'insensitive' } } } } } } },
            ],
          }
        : {},
      orderBy: { name: 'asc' },
      include: { _count: { select: { purchases: true } } },
    });
    if (!suppliers.length) return [];
    const stats = await this.prisma.$queryRaw<Array<{ supplierId: string; total: Prisma.Decimal; lastPurchaseAt: Date | null; materials: string[] | null }>>(Prisma.sql`
      SELECT pu."supplierId" AS "supplierId",
             COALESCE(SUM(pl."quantity" * pl."unitCostMinor"), 0)::numeric AS "total",
             MAX(pu."receivedAt") AS "lastPurchaseAt",
             ARRAY_AGG(DISTINCT i."name") FILTER (WHERE i."name" IS NOT NULL) AS "materials"
      FROM "Purchase" pu
      LEFT JOIN "PurchaseLine" pl ON pl."purchaseId" = pu."id"
      LEFT JOIN "InventoryItem" i ON i."id" = pl."inventoryItemId"
      WHERE pu."supplierId" IN (${Prisma.join(suppliers.map((supplier) => Prisma.sql`${supplier.id}::uuid`))})
      GROUP BY pu."supplierId"`);
    const statMap = new Map(stats.map((row) => [row.supplierId, row]));
    return suppliers.map((supplier) => {
      const stat = statMap.get(supplier.id);
      return {
        ...supplier,
        purchasedMaterials: stat?.materials ?? [],
        totalPurchasedMinor: minor(stat?.total),
        lastPurchaseAt: stat?.lastPurchaseAt ?? null,
      };
    });
  }

  async getSupplier(id: string) {
    const supplier = await this.prisma.supplier.findUnique({ where: { id } });
    if (!supplier) throw new NotFoundException('Supplier was not found');
    const purchases = await this.getPurchases({ supplierId: id });
    return {
      ...supplier,
      purchases,
      totalPurchasedMinor: purchases.reduce((sum, purchase) => sum + purchase.totalMinor, 0),
      lastPurchaseAt: purchases[0]?.receivedAt ?? null,
      purchasedMaterials: [...new Set(purchases.flatMap((purchase) => purchase.lines.map((line) => line.inventoryItem.name)))].sort(),
    };
  }

  async updateSupplier(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = updateSupplierSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.supplier.findUnique({ where: { id } });
      if (!previous) throw new NotFoundException('Supplier was not found');
      const supplier = await tx.supplier.update({ where: { id }, data: body });
      await this.audit(tx, user.id, 'SUPPLIER_UPDATED', 'Supplier', id, {
        previous: { name: previous.name, phone: previous.phone, email: previous.email, notes: previous.notes, suppliedItems: previous.suppliedItems, active: previous.active },
        current: { name: supplier.name, phone: supplier.phone, email: supplier.email, notes: supplier.notes, suppliedItems: supplier.suppliedItems, active: supplier.active },
      });
      return supplier;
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

  /** Validates purchase lines and converts them to the inventory base unit. */
  private async preparePurchaseLines(tx: TransactionClient, lines: Array<{ inventoryItemId: string; unitId?: string; quantity: string; unitCostMinor: number }>) {
    return Promise.all(lines.map(async (line) => {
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
  }

  /** Locks inventory rows in a fixed order so concurrent sales and purchases cannot lose updates. */
  private async lockInventoryItems(tx: TransactionClient, ids: string[]) {
    for (const id of [...new Set(ids)].sort()) {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "InventoryItem" WHERE "id" = ${id}::uuid FOR UPDATE`);
    }
  }

  /** Adds received stock and updates the weighted-average unit cost. */
  private async applyPurchaseLine(tx: TransactionClient, line: { inventoryItemId: string; baseQuantity: Prisma.Decimal; baseUnitCostMinor: Prisma.Decimal }) {
    const item = await tx.inventoryItem.findUnique({ where: { id: line.inventoryItemId } });
    if (!item) throw new NotFoundException('Inventory item was not found');
    const oldQuantity = item.quantityOnHand;
    const newQuantity = oldQuantity.plus(line.baseQuantity);
    const nextAverage = oldQuantity.gt(0) && item.averageUnitCostMinor && newQuantity.gt(0)
      ? oldQuantity.mul(item.averageUnitCostMinor).plus(line.baseQuantity.mul(line.baseUnitCostMinor)).div(newQuantity)
      : line.baseUnitCostMinor;
    await tx.inventoryItem.update({
      where: { id: item.id },
      data: { quantityOnHand: { increment: line.baseQuantity }, averageUnitCostMinor: nextAverage },
    });
  }

  /** Takes a previously received line back out (used when a purchase is edited). */
  private async reversePurchaseLine(tx: TransactionClient, line: { inventoryItemId: string; baseQuantity: Prisma.Decimal; baseUnitCostMinor: Prisma.Decimal }) {
    const item = await tx.inventoryItem.findUnique({ where: { id: line.inventoryItemId } });
    if (!item) return;
    const remaining = item.quantityOnHand.minus(line.baseQuantity);
    let average = item.averageUnitCostMinor;
    if (average && remaining.gt(0) && item.quantityOnHand.gt(0)) {
      const value = item.quantityOnHand.mul(average).minus(line.baseQuantity.mul(line.baseUnitCostMinor));
      // When stock was already used the old average cannot be recovered exactly; keep it then.
      if (value.gt(0)) average = value.div(remaining);
    }
    await tx.inventoryItem.update({
      where: { id: item.id },
      data: { quantityOnHand: { decrement: line.baseQuantity }, averageUnitCostMinor: average },
    });
  }

  private async writePurchaseMovements(tx: TransactionClient, user: AuthenticatedUser, purchase: { id: string; receivedAt: Date; lines: Array<{ inventoryItemId: string; baseQuantity: Prisma.Decimal; baseUnitCostMinor: Prisma.Decimal }> }, supplierName: string) {
    for (const line of purchase.lines) {
      await tx.stockMovement.create({
        data: {
          inventoryItemId: line.inventoryItemId,
          quantityDelta: line.baseQuantity,
          unitCostMinor: line.baseUnitCostMinor,
          source: 'PURCHASE',
          sourceId: purchase.id,
          reason: supplierName,
          createdBy: user.id,
          occurredAt: purchase.receivedAt,
        },
      });
    }
  }

  async receivePurchase(user: AuthenticatedUser, rawBody: unknown) {
    const body = purchaseReceiptSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id: body.supplierId } });
      if (!supplier?.active) throw new BadRequestException('Selected supplier is unavailable');
      const lines = await this.preparePurchaseLines(tx, body.lines);
      await this.lockInventoryItems(tx, lines.map((line) => line.inventoryItemId));
      const purchase = await tx.purchase.create({
        data: {
          supplierId: supplier.id,
          reference: body.reference || null,
          notes: body.notes || null,
          receivedBy: user.id,
          receivedAt: new Date(body.receivedAt),
          lines: {
            create: lines,
          },
        },
        include: { lines: true },
      });
      for (const line of purchase.lines) await this.applyPurchaseLine(tx, line);
      await this.writePurchaseMovements(tx, user, purchase, supplier.name);
      await this.audit(tx, user.id, 'PURCHASE_RECEIVED', 'Purchase', purchase.id, {
        supplier: supplier.name,
        lineCount: purchase.lines.length,
      });
      return purchase;
    });
  }

  /**
   * Corrects a recorded purchase (supplier, date, reference, quantities or prices). The old lines
   * are taken back out of stock, the new lines are received, and the purchase's stock movements
   * are rewritten so reports use the corrected figures. The audit log keeps both versions.
   */
  async updatePurchase(user: AuthenticatedUser, id: string, rawBody: unknown) {
    const body = purchaseReceiptSchema.parse(rawBody);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Purchase" WHERE "id" = ${id}::uuid FOR UPDATE`);
      const previous = await tx.purchase.findUnique({ where: { id }, include: { lines: true, supplier: true } });
      if (!previous) throw new NotFoundException('Purchase was not found');
      const supplier = body.supplierId === previous.supplierId
        ? previous.supplier
        : await tx.supplier.findUnique({ where: { id: body.supplierId } });
      if (!supplier || (!supplier.active && supplier.id !== previous.supplierId)) {
        throw new BadRequestException('Selected supplier is unavailable');
      }
      const lines = await this.preparePurchaseLines(tx, body.lines);
      await this.lockInventoryItems(tx, [...previous.lines.map((line) => line.inventoryItemId), ...lines.map((line) => line.inventoryItemId)]);
      for (const line of previous.lines) await this.reversePurchaseLine(tx, line);
      await tx.stockMovement.deleteMany({ where: { source: 'PURCHASE', sourceId: id } });
      await tx.purchaseLine.deleteMany({ where: { purchaseId: id } });
      const purchase = await tx.purchase.update({
        where: { id },
        data: {
          supplierId: supplier.id,
          reference: body.reference || null,
          notes: body.notes || null,
          receivedAt: new Date(body.receivedAt),
          lines: { create: lines },
        },
        include: { lines: true },
      });
      for (const line of purchase.lines) await this.applyPurchaseLine(tx, line);
      await this.writePurchaseMovements(tx, user, purchase, supplier.name);
      const describe = (record: { supplierId: string; reference: string | null; notes: string | null; receivedAt: Date; lines: Array<{ inventoryItemId: string; quantity: Prisma.Decimal; unitNameSnapshot: string; unitCostMinor: Prisma.Decimal }> }) => ({
        supplierId: record.supplierId,
        reference: record.reference,
        notes: record.notes,
        receivedAt: record.receivedAt.toISOString(),
        lines: record.lines.map((line) => ({
          inventoryItemId: line.inventoryItemId,
          quantity: line.quantity.toString(),
          unit: line.unitNameSnapshot,
          unitCostMinor: line.unitCostMinor.toString(),
        })),
      });
      await this.audit(tx, user.id, 'PURCHASE_UPDATED', 'Purchase', id, { previous: describe(previous), current: describe(purchase) });
      return purchase;
    });
  }

  async getPurchases(rawQuery: unknown = {}) {
    const query = purchasesQuerySchema.parse(rawQuery ?? {});
    const term = query.search?.trim();
    const purchases = await this.prisma.purchase.findMany({
      where: {
        ...(query.supplierId ? { supplierId: query.supplierId } : {}),
        ...(query.from || query.to
          ? { receivedAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } }
          : {}),
        ...(term
          ? {
              OR: [
                { reference: { contains: term, mode: 'insensitive' } },
                { notes: { contains: term, mode: 'insensitive' } },
                { supplier: { name: { contains: term, mode: 'insensitive' } } },
                { lines: { some: { inventoryItem: { name: { contains: term, mode: 'insensitive' } } } } },
              ],
            }
          : {}),
      },
      orderBy: { receivedAt: 'desc' },
      take: 500,
      include: {
        supplier: { select: { id: true, name: true } },
        user: { select: { displayName: true } },
        lines: { include: { inventoryItem: { select: { name: true, unit: true } } } },
      },
    });
    return purchases.map((purchase) => ({
      ...purchase,
      totalMinor: purchase.lines.reduce((sum, line) => sum + minor(line.quantity.mul(line.unitCostMinor)), 0),
    }));
  }

  /**
   * Sales history with search (receipt number, product, cashier), filters and pagination.
   * Cashiers only see their own sales and never see cost fields.
   */
  async getSalesHistory(user: AuthenticatedUser, raw: Record<string, string | undefined>) {
    const page = Math.max(1, Number.parseInt(raw.page ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(raw.pageSize ?? '25', 10) || 25));
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (raw.shiftId && !uuidPattern.test(raw.shiftId)) throw new BadRequestException('Invalid shift identifier');
    if (raw.paymentMethod && !['CASH', 'INSTAPAY', 'UNSPECIFIED'].includes(raw.paymentMethod)) {
      throw new BadRequestException('Unknown payment method');
    }
    const search = raw.search?.trim().replace(/^#/, '').slice(0, 120);
    const where: Prisma.SaleWhereInput = {
      occurredAt: parseRange(raw.from, raw.to),
      ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
      ...(raw.shiftId ? { shiftId: raw.shiftId } : {}),
      ...(raw.paymentMethod === 'UNSPECIFIED' ? { paymentMethod: null } : raw.paymentMethod ? { paymentMethod: raw.paymentMethod as 'CASH' | 'INSTAPAY' } : {}),
      ...(search
        ? {
            OR: [
              ...(uuidPattern.test(search) ? [{ id: search }] : []),
              ...(/^\d{1,9}$/.test(search) ? [{ receiptNumber: Number(search) }] : []),
              { lines: { some: { productNameSnapshot: { contains: search, mode: 'insensitive' as const } } } },
              { user: { displayName: { contains: search, mode: 'insensitive' as const } } },
              { user: { username: { contains: search, mode: 'insensitive' as const } } },
              { customerName: { contains: search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [total, sums, records] = await Promise.all([
      this.prisma.sale.count({ where }),
      this.prisma.sale.aggregate({ where, _sum: { totalMinor: true } }),
      this.prisma.sale.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          user: { select: { displayName: true, username: true } },
          shift: { select: { id: true, shiftNumber: true, shiftName: true, openedAt: true } },
          lines: true,
        },
      }),
    ]);
    const visible = user.role === 'ADMIN'
      ? records
      : records.map((sale) => ({
          ...Object.fromEntries(Object.entries(sale).filter(([key]) => key !== 'costMinor')),
          lines: sale.lines.map((line) => Object.fromEntries(Object.entries(line).filter(([key]) => key !== 'lineCostMinor'))),
        }));
    return {
      records: visible,
      totals: { count: total, amountMinor: sums._sum.totalMinor ?? 0 },
      pagination: { page, pageSize, total },
    };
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
    // The backup runs in the background: opening or closing a shift never waits for it.
    const running = this.shiftBackupRunner(event.type, event.payload.id).catch((error: unknown) => {
      console.error(`Automatic backup failed after ${event.type} for shift ${event.payload.id}:`, error);
    });
    this.pendingBackups.add(running);
    void running.finally(() => this.pendingBackups.delete(running));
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
      const occurredAt = new Date(event.occurredAt);
      // A sale belongs to the shift it was made in. It is still recorded if that shift was closed
      // afterwards (for example a sale that was waiting on the device), but never after the close.
      if (!shift || shift.openedBy !== user.id || (shift.closedAt && occurredAt > shift.closedAt)) {
        throw new ConflictException('The sale requires your currently open shift');
      }
      const tableCount = await this.tableCount(tx);
      const tableNumber = event.payload.tableNumber ?? null;
      if (tableNumber !== null && tableNumber > tableCount) {
        throw new BadRequestException(`Table ${tableNumber} does not exist`);
      }
      const heldOrderId = event.payload.heldOrderId ?? null;
      if (heldOrderId) {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "HeldOrder" WHERE "id" = ${heldOrderId}::uuid FOR UPDATE`);
        const heldOrder = await tx.heldOrder.findUnique({ where: { id: heldOrderId } });
        if (!heldOrder) throw new NotFoundException('The open bill was not found');
        if (heldOrder.status !== 'OPEN') {
          throw new ConflictException(heldOrder.status === 'PAID' ? 'This bill was already paid' : 'This bill was cancelled');
        }
      }
      const priceDifferences: Array<{ productId: string; chargedMinor: number; currentMinor: number | null }> = [];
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
            options: true,
            recipe: { include: { inventoryItem: true } },
            directInventoryItem: true,
          },
        });
        // Products are never deleted, only deactivated; a sale of a product that was deactivated
        // or repriced after it was rung up is still recorded at the price the customer paid.
        if (!product) throw new ConflictException('A product in this sale was not found');
        const selectedOption = input.optionId
          ? product.options.find((option) => option.id === input.optionId)
          : undefined;
        const optionName = selectedOption?.name ?? (input.optionId ? input.optionName?.trim() || null : null);
        const currentPriceMinor = product.basePriceMinor === null
          ? null
          : product.basePriceMinor + (selectedOption?.priceAdjustmentMinor ?? 0);
        const unitPriceMinor = input.cachedUnitPriceMinor;
        if (currentPriceMinor !== unitPriceMinor) {
          priceDifferences.push({ productId: product.id, chargedMinor: unitPriceMinor, currentMinor: currentPriceMinor });
        }
        const lineTotalMinor = toMoneyMinor(new Prisma.Decimal(unitPriceMinor).mul(quantity));
        totalMinor += lineTotalMinor;

        let productCostMinor = new Prisma.Decimal(0);
        // A product with no recipe and no direct stock item has no recorded cost: unknown, not free.
        let productCostKnown = product.recipe.length > 0 || product.directInventoryItem !== null;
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
          optionNameSnapshot: optionName,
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
          tableNumber,
          occurredAt,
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
      if (heldOrderId) {
        await tx.heldOrder.update({
          where: { id: heldOrderId },
          data: { status: 'PAID', saleId: sale.id, closedAt: new Date(), closedBy: user.id, updatedBy: user.id },
        });
      }
      await this.audit(tx, user.id, 'SALE_COMPLETED', 'Sale', sale.id, {
        totalMinor,
        orderType: sale.orderType,
        paymentMethod: sale.paymentMethod,
        customerName: sale.customerName,
        tableNumber,
        heldOrderId,
        receiptNumber,
        ...(priceDifferences.length ? { priceDifferences } : {}),
      });
      return receiptNumber;
    }

    // V2: the returns workflow was removed. Historical ReturnRecord rows stay untouched, but a
    // return still queued on an old device is answered with a conflict and never recorded.
    throw new ConflictException('Returns are no longer recorded in CHRISTO CAFE. This queued return was not saved.');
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
