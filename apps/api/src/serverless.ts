import type { IncomingMessage, ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { DEFAULT_WEB_ORIGIN } from './auth/allowed-origins';

/**
 * Entry point for the hosted deployment (Vercel Function, see /api/index.js and vercel.json).
 * The Nest application is created once per function instance and reused between requests.
 * The local installation keeps using main.ts.
 */
type RequestHandler = (request: IncomingMessage, response: ServerResponse) => void;

let server: Promise<RequestHandler> | undefined;

async function createServer(): Promise<RequestHandler> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  // Vercel's edge sets X-Forwarded-For, so sign-in attempt limits apply per visitor.
  app.set('trust proxy', true);
  configureApp(app, process.env.WEB_ORIGIN ?? DEFAULT_WEB_ORIGIN);
  await app.init();
  return app.getHttpAdapter().getInstance() as RequestHandler;
}

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  server ??= createServer().catch((error: unknown) => {
    server = undefined;
    throw error;
  });
  (await server)(request, response);
}
