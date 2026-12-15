import { Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Post } from '@nestjs/common';
import { receiptPrintSchema, testPrintSchema, type ReceiptPrintRequest, type TestPrintRequest } from '@christo-cafe/contracts';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { ZodPipe } from '../auth/zod.pipe';
import { readSettings } from '../business/settings';
import { PrismaService } from '../prisma/prisma.service';
import { assertRaster, receiptJob, type ReceiptRaster } from './escpos';
import { PrinterService } from './printer.service';

function rasterOf(body: { widthDots: number; heightDots: number; rasterBase64: string }): ReceiptRaster {
  const image = { widthDots: body.widthDots, heightDots: body.heightDots, raster: Buffer.from(body.rasterBase64, 'base64') };
  try {
    assertRaster(image);
  } catch (cause) {
    throw new ConflictException(cause instanceof Error ? cause.message : 'The receipt image is invalid');
  }
  return image;
}

@Controller()
export class PrintingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly printer: PrinterService,
  ) {}

  @Roles('ADMIN')
  @Get('admin/printers')
  printers() {
    return this.printer.listPrinters();
  }

  /**
   * Prints a saved sale's receipt on the receipt printer. The cash drawer opens only on the
   * first print of a sale (never on reprints), and only when openDrawerOnSale is on.
   */
  @Post('print/receipt')
  @HttpCode(200)
  async printReceipt(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(receiptPrintSchema)) body: ReceiptPrintRequest,
  ) {
    const settings = await readSettings(this.prisma);
    if (!settings.receiptPrinterName) throw new ConflictException('No receipt printer is set up. An administrator can choose it in Settings.');
    const sale = await this.prisma.sale.findUnique({ where: { id: body.saleId }, select: { id: true, userId: true, receiptNumber: true } });
    if (!sale) throw new NotFoundException('The sale to print was not found');
    if (user.role !== 'ADMIN' && sale.userId !== user.id) throw new ForbiddenException('You can only print your own receipts');
    const image = rasterOf(body);

    let openDrawer = false;
    if (body.openDrawer && settings.openDrawerOnSale) {
      const opened = await this.prisma.auditEvent.count({ where: { action: 'CASH_DRAWER_OPENED', entityType: 'Sale', entityId: sale.id } });
      openDrawer = opened === 0;
    }
    await this.printer.send(settings.receiptPrinterName, receiptJob(image, { openDrawer }));
    await this.prisma.auditEvent.create({
      data: {
        actorId: user.id,
        action: openDrawer ? 'CASH_DRAWER_OPENED' : 'RECEIPT_PRINTED',
        entityType: 'Sale',
        entityId: sale.id,
        details: { printer: settings.receiptPrinterName, receiptNumber: sale.receiptNumber, drawerOpened: openDrawer },
        occurredAt: new Date(),
      },
    });
    return { printed: true, drawerOpened: openDrawer };
  }

  /** Test page for Settings; can try a printer before it is saved. */
  @Roles('ADMIN')
  @Post('admin/print/test')
  @HttpCode(200)
  async testPrint(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodPipe(testPrintSchema)) body: TestPrintRequest,
  ) {
    const settings = await readSettings(this.prisma);
    const printerName = body.printerName ?? settings.receiptPrinterName;
    if (!printerName) throw new ConflictException('Choose a receipt printer first');
    await this.printer.send(printerName, receiptJob(rasterOf(body), { openDrawer: body.openDrawer }));
    await this.prisma.auditEvent.create({
      data: {
        actorId: user.id,
        action: body.openDrawer ? 'CASH_DRAWER_OPENED' : 'RECEIPT_PRINTED',
        entityType: 'Printer',
        entityId: 'test',
        details: { printer: printerName, test: true, drawerOpened: body.openDrawer },
        occurredAt: new Date(),
      },
    });
    return { printed: true, drawerOpened: body.openDrawer };
  }
}
