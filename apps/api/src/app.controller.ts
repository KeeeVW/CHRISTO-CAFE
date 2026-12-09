import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from './auth/auth.decorators';
import { PrismaService } from './prisma/prisma.service';

export type HealthResponse = {
  status: 'ok';
  database: 'ok';
  uptimeSeconds: number;
};

@Controller('health')
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Reports healthy only when the API can run a query against PostgreSQL, so the
   * launcher and the browser can distinguish "server down" from "database down".
   */
  @Public()
  @Get()
  async health(): Promise<HealthResponse> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        database: 'unavailable',
        message: 'The CHRISTO CAFE database is not reachable. Check the PostgreSQL service.',
      });
    }
    return { status: 'ok', database: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }
}
