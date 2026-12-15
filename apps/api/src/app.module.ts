import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './auth/auth.module';
import { RolesGuard } from './auth/roles.guard';
import { SessionGuard } from './auth/session.guard';
import { BusinessController } from './business/business.controller';
import { BusinessService, runShiftBackup, SHIFT_BACKUP_RUNNER } from './business/business.service';
import { AnalyticsService } from './business/analytics.service';
import { ExpensesService } from './business/expenses.service';
import { HeldOrdersService } from './business/held-orders.service';
import { AppController } from './app.controller';
import { PrismaModule } from './prisma/prisma.module';
import { PrintingController } from './printing/printing.controller';
import { PrinterService } from './printing/printer.service';
import { SetupController } from './setup/setup.controller';

// The frontend is served by the local web server on port 5800
// (apps/api/scripts/Serve-ChristoCafeWeb.cjs), which proxies /api to this API.
// The API itself serves JSON only.
@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        redact: ['req.headers.cookie', 'req.headers.authorization', 'req.body.password'],
        autoLogging: {
          // Health probes from the launcher and the browser would otherwise flood the log.
          ignore: (request) => request.url === '/api/health',
        },
        transport: process.env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { colorize: true, singleLine: true } }
          : undefined,
      },
    }),
    PrismaModule,
    AuthModule,
  ],
  controllers: [AppController, BusinessController, PrintingController, SetupController],
  providers: [
    BusinessService,
    AnalyticsService,
    ExpensesService,
    HeldOrdersService,
    PrinterService,
    { provide: SHIFT_BACKUP_RUNNER, useValue: runShiftBackup },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
