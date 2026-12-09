import { resolve } from 'node:path';
import { config } from 'dotenv';
config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(__dirname, '../../../.env') });

import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { z } from 'zod';
import { AppModule } from './app.module';
import { allowedOrigins, DEFAULT_WEB_ORIGIN } from './auth/allowed-origins';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

const environmentSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required (see .env.example)'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  WEB_ORIGIN: z.string().url().default(DEFAULT_WEB_ORIGIN),
});

async function bootstrap(): Promise<void> {
  const env = environmentSchema.parse(process.env);
  if (!LOOPBACK_HOSTS.has(env.API_HOST)) {
    console.warn(
      `API_HOST is ${env.API_HOST}; the API is reachable from other devices on the network. ` +
        'Use 127.0.0.1 for a single-computer installation.',
    );
  }

  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();

  const corsOrigins = allowedOrigins(env.WEB_ORIGIN);
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      callback(null, !origin || corsOrigins.includes(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
  });
  app.use(cookieParser());
  // The application is served over plain HTTP on the local computer, so HTTPS-only
  // headers (HSTS, upgrade-insecure-requests) are disabled. Enable them behind a
  // TLS-terminating proxy for a hosted deployment.
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'same-site' },
    strictTransportSecurity: false,
    contentSecurityPolicy: {
      useDefaults: true,
      directives: { 'upgrade-insecure-requests': null },
    },
  }));
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));
  await app.listen(env.API_PORT, env.API_HOST);
  console.info(`CHRISTO CAFE API listening on http://${env.API_HOST}:${env.API_PORT}/api`);
}

bootstrap().catch((error: unknown) => {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE') {
    console.error(
      `API startup failed: port ${process.env.API_PORT ?? 3100} is already in use. ` +
        'Run Check-ChristoCafe.ps1 to see which process owns it.',
    );
  } else {
    console.error('API startup failed:', error);
  }
  process.exitCode = 1;
});
