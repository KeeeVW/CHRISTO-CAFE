import { type INestApplication, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { allowedOrigins } from './auth/allowed-origins';

/**
 * HTTP configuration shared by the running API (main.ts) and the integration
 * tests, so both exercise the same prefix, CORS, cookies, headers and validation.
 */
export function configureApp(app: INestApplication, webOrigin: string): void {
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();

  const corsOrigins = allowedOrigins(webOrigin);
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
  // Receipts are sent to the printer as images (up to about 600 KB as JSON).
  (app as INestApplication & { useBodyParser?: (type: string, options: { limit: string }) => void })
    .useBodyParser?.('json', { limit: '1mb' });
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
}
