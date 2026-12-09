import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  createCategorySchema,
  createInventoryItemSchema,
  createProductSchema,
  createSupplierSchema,
  createUserSchema,
  adminReturnsQuerySchema,
  resetBusinessDataSchema,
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
import { BusinessService } from './business.service';

@Controller()
export class BusinessController {
  constructor(private readonly business: BusinessService) {}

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

  @Get('returns')
  returns(
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('shiftId') shiftId?: string,
  ) {
    return this.business.getReturns(user, from, to, shiftId);
  }

  @Get('shifts')
  shifts(@CurrentUser() user: AuthenticatedUser) {
    return this.business.getShifts(user);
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
  suppliers() {
    return this.business.getSuppliers();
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
  @Get('admin/purchases')
  purchases() {
    return this.business.getPurchases();
  }

  @Roles('ADMIN')
  @Get('admin/users')
  users() {
    return this.business.getUsers();
  }

  @Roles('ADMIN')
  @Get('admin/returns')
  adminReturns(
    @CurrentUser() user: AuthenticatedUser,
    @Query(new ZodPipe(adminReturnsQuerySchema)) query: unknown,
  ) {
    return this.business.getAdminReturns(user, query);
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
