import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  BadRequestException,
  Header,
  StreamableFile,
} from '@nestjs/common';
import {
  cashierExpenseSchema,
  cancelHeldOrderSchema,
  heldOrderSchema,
  settingsUpdateSchema,
  createCategorySchema,
  createInventoryItemSchema,
  createProductSchema,
  createSupplierSchema,
  analyticsQuerySchema,
  createUserSchema,
  createExpenseSchema,
  expensesQuerySchema,
  inventoryHistoryQuerySchema,
  purchasesQuerySchema,
  deleteExpenseSchema,
  expenseCategorySchema,
  resetBusinessDataSchema,
  simpleInventoryItemSchema,
  stockMovementSchema,
  updateExpenseCategorySchema,
  updateExpenseSchema,
  updateInventoryItemSchema,
  updateSupplierSchema,
  inventoryAdjustmentSchema,
  inventoryMovementsQuerySchema,
  purchaseReceiptSchema,
  setActiveSchema,
  syncRequestSchema,
  updateUserSchema,
} from '@christo-cafe/contracts';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ZodPipe } from '../auth/zod.pipe';
import { AnalyticsService } from './analytics.service';
import { BusinessService } from './business.service';
import { ExpensesService } from './expenses.service';
import { shiftTypeOf, summarizeFinance } from './finance';
import { HeldOrdersService } from './held-orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { businessMonthOf, monthlyWorkbookBuffer, workbookFileName } from '../reports/monthly-workbook';

@Controller()
export class BusinessController {
  constructor(
    private readonly business: BusinessService,
    private readonly analytics: AnalyticsService,
    private readonly expenses: ExpensesService,
    private readonly heldOrders: HeldOrdersService,
    private readonly prisma: PrismaService,
  ) {}

  // ---------------------------------------------------------------- settings, system, stock alerts

  @Get('settings')
  settings() {
    return this.heldOrders.getSettings();
  }

  @Roles('ADMIN')
  @Patch('admin/settings')
  saveSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(settingsUpdateSchema)) body: unknown,
  ) {
    return this.heldOrders.saveSettings(user, body);
  }

  @Get('system/status')
  systemStatus() {
    return this.business.getSystemStatus();
  }

  @Get('inventory/low-stock')
  lowStock() {
    return this.business.getLowStock();
  }

  // ---------------------------------------------------------------- open bills (tables)

  @Get('held-orders')
  openHeldOrders() {
    return this.heldOrders.listOpen();
  }

  @Post('held-orders')
  createHeldOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(heldOrderSchema)) body: unknown,
  ) {
    return this.heldOrders.create(user, body);
  }

  @Put('held-orders/:id')
  updateHeldOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(heldOrderSchema)) body: unknown,
  ) {
    return this.heldOrders.update(user, id, body);
  }

  @Post('held-orders/:id/cancel')
  cancelHeldOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(cancelHeldOrderSchema)) body: unknown,
  ) {
    return this.heldOrders.cancel(user, id, body);
  }

  // ---------------------------------------------------------------- cashier drawer expenses

  @Get('expense-categories')
  expenseCategoriesForCashier() {
    return this.expenses.activeCategories();
  }

  @Roles('CASHIER')
  @Post('expenses')
  recordDrawerExpense(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(cashierExpenseSchema)) body: unknown,
  ) {
    return this.expenses.createForCashier(user, body);
  }

  // ---------------------------------------------------------------- monthly Excel file

  @Roles('ADMIN')
  @Get('admin/reports/monthly-workbook')
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async monthlyWorkbook(@Query('month') month?: string) {
    const selected = month ?? businessMonthOf(new Date());
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selected)) throw new BadRequestException('Month must use YYYY-MM format');
    const buffer = await monthlyWorkbookBuffer(this.prisma, selected);
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${workbookFileName(selected)}"`,
    });
  }

  @Get('catalog')
  catalog() {
    return this.business.getCatalog();
  }

  @Get('shifts/current')
  currentShift() {
    return this.business.getCurrentShift();
  }

  @Post('sync')
  sync(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(syncRequestSchema)) body: { events: unknown[] },
  ) {
    return this.business.sync(user, body.events);
  }

  @Get('sales')
  sales(
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('shiftId') shiftId?: string,
    @Query('search') search?: string,
  ) {
    return this.business.getSales(user, from, to, shiftId, search);
  }

  @Get('sales/history')
  salesHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.business.getSalesHistory(user, query);
  }

  @Get('shifts')
  async shifts(@CurrentUser() user: AuthenticatedUser, @Query('limit') limit?: string) {
    const shifts = await this.business.getShifts(user, limit ? Number.parseInt(limit, 10) || 300 : 300);
    const figures = user.role === 'ADMIN'
      ? await this.analytics.shiftListFigures(shifts.map((shift) => shift.id))
      : null;
    return shifts.map((shift) => {
      const type = shiftTypeOf({ username: shift.openUser.username, shiftName: shift.shiftName, openedAt: shift.openedAt });
      const figure = figures?.get(shift.id);
      if (!figure) return { ...shift, type };
      const finance = summarizeFinance(figure.finance);
      return {
        ...shift,
        type,
        averageOrderMinor: finance.averageOrderMinor,
        costedRevenueMinor: finance.costedRevenueMinor,
        uncostedRevenueMinor: finance.uncostedRevenueMinor,
        costComplete: finance.costComplete,
        grossProfitMinor: finance.grossProfitMinor,
        expensesMinor: finance.expensesMinor,
        expensesCount: finance.expensesCount,
        netOperatingMinor: finance.netOperatingMinor,
      };
    });
  }

  @Get('shifts/current/summary')
  currentShiftSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.analytics.getCurrentShiftSummary(user);
  }

  @Get('shifts/:id/summary')
  shiftSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.analytics.getShiftSummary(user, id);
  }

  @Get('shifts/:id/report')
  shiftReport(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.business.getShiftReport(user, id);
  }

  @Get('reports/sales')
  salesReport(
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.business.getSalesReport(user, from, to);
  }

  @Get('reports/period')
  periodReport(
    @CurrentUser() user: AuthenticatedUser,
    @Query('kind') kind: string,
    @Query('date') date: string,
  ) {
    return this.business.getPeriodReport(user, kind, date);
  }

  @Get('reports/overview')
  overview(@CurrentUser() user: AuthenticatedUser) {
    return this.business.getOverview(user);
  }

  @Roles('ADMIN')
  @Get('reports/analytics')
  analyticsReport(@Query(new ZodPipe(analyticsQuerySchema)) query: unknown) {
    return this.analytics.getAnalytics(query);
  }

  // ---------------------------------------------------------------- expenses (administrators)

  @Roles('ADMIN')
  @Get('admin/expenses/categories')
  expenseCategories() {
    return this.expenses.categories();
  }

  @Roles('ADMIN')
  @Post('admin/expenses/categories')
  createExpenseCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(expenseCategorySchema)) body: unknown,
  ) {
    return this.expenses.createCategory(user, body);
  }

  @Roles('ADMIN')
  @Patch('admin/expenses/categories/:id')
  updateExpenseCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateExpenseCategorySchema)) body: unknown,
  ) {
    return this.expenses.updateCategory(user, id, body);
  }

  @Roles('ADMIN')
  @Get('admin/expenses')
  expensesList(@Query(new ZodPipe(expensesQuerySchema)) query: unknown) {
    return this.expenses.list(query);
  }

  @Roles('ADMIN')
  @Post('admin/expenses')
  createExpense(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(createExpenseSchema)) body: unknown,
  ) {
    return this.expenses.create(user, body);
  }

  @Roles('ADMIN')
  @Get('admin/expenses/:id')
  expense(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.expenses.get(id);
  }

  @Roles('ADMIN')
  @Patch('admin/expenses/:id')
  updateExpense(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateExpenseSchema)) body: unknown,
  ) {
    return this.expenses.update(user, id, body);
  }

  @Roles('ADMIN')
  @Delete('admin/expenses/:id')
  deleteExpense(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(deleteExpenseSchema)) body: unknown,
  ) {
    return this.expenses.remove(user, id, body);
  }

  @Roles('ADMIN')
  @Get('admin/products')
  adminProducts() {
    return this.business.getAdminProducts();
  }

  @Roles('ADMIN')
  @Post('admin/products')
  createProduct(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(createProductSchema)) body: unknown,
  ) {
    return this.business.saveProduct(user, body, null);
  }

  @Roles('ADMIN')
  @Patch('admin/products/:id')
  updateProduct(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(createProductSchema)) body: unknown,
  ) {
    return this.business.saveProduct(user, body, id);
  }

  @Roles('ADMIN')
  @Patch('admin/products/:id/active')
  setProductActive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(setActiveSchema)) body: { active: boolean },
  ) {
    return this.business.setProductActive(user, id, body.active);
  }

  @Roles('ADMIN')
  @Get('admin/categories')
  categories() {
    return this.business.getCategories();
  }

  @Roles('ADMIN')
  @Post('admin/categories')
  createCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(createCategorySchema)) body: { name: string },
  ) {
    return this.business.createCategory(user, body.name);
  }

  @Roles('ADMIN')
  @Get('admin/inventory')
  inventory() {
    return this.business.getInventory();
  }

  @Roles('ADMIN')
  @Post('admin/inventory')
  createInventoryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(createInventoryItemSchema)) body: unknown,
  ) {
    return this.business.createInventoryItem(user, body);
  }

  @Roles('ADMIN')
  @Post('admin/inventory/items')
  createSimpleInventoryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(simpleInventoryItemSchema)) body: unknown,
  ) {
    return this.business.createSimpleInventoryItem(user, body);
  }

  @Roles('ADMIN')
  @Post('admin/inventory/stock-movements')
  recordStockMovement(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(stockMovementSchema)) body: unknown,
  ) {
    return this.business.recordStockMovement(user, body);
  }

  @Roles('ADMIN')
  @Get('admin/inventory/history')
  inventoryHistory(@Query(new ZodPipe(inventoryHistoryQuerySchema)) query: unknown) {
    return this.business.getInventoryHistory(query);
  }

  @Roles('ADMIN')
  @Patch('admin/inventory/:id')
  updateInventoryItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateInventoryItemSchema)) body: unknown,
  ) {
    return this.business.updateInventoryItem(user, id, body);
  }

  @Roles('ADMIN')
  @Post('admin/inventory/adjust')
  adjustInventory(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(inventoryAdjustmentSchema)) body: unknown,
  ) {
    return this.business.adjustInventory(user, body);
  }

  @Roles('ADMIN')
  @Get('admin/inventory/movements')
  inventoryMovements(
    @Query(new ZodPipe(inventoryMovementsQuerySchema)) query: { itemId?: string },
  ) {
    return this.business.getInventoryMovements(query.itemId);
  }

  @Roles('ADMIN')
  @Get('admin/suppliers')
  suppliers(@Query('search') search?: string) {
    return this.business.getSuppliers(search);
  }

  @Roles('ADMIN')
  @Get('admin/suppliers/:id')
  supplier(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.business.getSupplier(id);
  }

  @Roles('ADMIN')
  @Patch('admin/suppliers/:id')
  updateSupplier(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateSupplierSchema)) body: unknown,
  ) {
    return this.business.updateSupplier(user, id, body);
  }

  @Roles('ADMIN')
  @Post('admin/suppliers')
  createSupplier(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(createSupplierSchema)) body: unknown,
  ) {
    return this.business.createSupplier(user, body);
  }

  @Roles('ADMIN')
  @Post('admin/purchases')
  receivePurchase(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(purchaseReceiptSchema)) body: unknown,
  ) {
    return this.business.receivePurchase(user, body);
  }

  @Roles('ADMIN')
  @Put('admin/purchases/:id')
  updatePurchase(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(purchaseReceiptSchema)) body: unknown,
  ) {
    return this.business.updatePurchase(user, id, body);
  }

  @Roles('ADMIN')
  @Get('admin/purchases')
  purchases(@Query(new ZodPipe(purchasesQuerySchema)) query: unknown) {
    return this.business.getPurchases(query);
  }

  @Roles('ADMIN')
  @Get('admin/users')
  users() {
    return this.business.getUsers();
  }

  @Roles('ADMIN')
  @Post('admin/reset-business-data')
  resetBusinessData(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(resetBusinessDataSchema)) body: unknown,
  ) {
    return this.business.resetBusinessData(user, body);
  }

  @Roles('ADMIN')
  @Get('admin/audit')
  audit() {
    return this.business.getAuditEvents();
  }

  @Roles('ADMIN')
  @Post('admin/users')
  createUser(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(createUserSchema)) body: unknown,
  ) {
    return this.business.createUser(user, body);
  }

  @Roles('ADMIN')
  @Patch('admin/users/:id/active')
  setUserActive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(setActiveSchema)) body: { active: boolean },
  ) {
    return this.business.setUserActive(user, id, body.active);
  }

  @Roles('ADMIN')
  @Patch('admin/users/:id')
  updateUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateUserSchema)) body: unknown,
  ) {
    return this.business.updateUser(user, id, body);
  }
}
