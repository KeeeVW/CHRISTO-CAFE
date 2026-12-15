import { resolve } from 'node:path';
import { config } from 'dotenv';
config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(__dirname, '../../../.env') });

import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { z } from 'zod';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { DEFAULT_WEB_ORIGIN } from './auth/allowed-origins';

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
  configureApp(app, env.WEB_ORIGIN);
  await app.listen(env.API_PORT, env.API_HOST);
  console.info(`CHRISTO CAFE API listening on http://${env.API_HOST}:${env.API_PORT}/api`);
}

bootstrap().catch((error: unknown) => {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE') {
    console.error(
      `API startup failed: port ${process.env.API_PORT ?? 3100} is already in use. ` +
        'Stop the process that owns it (Stop-ChristoCafe.ps1) and try again.',
    );
  } else {
    console.error('API startup failed:', error);
  }
  process.exitCode = 1;
});
