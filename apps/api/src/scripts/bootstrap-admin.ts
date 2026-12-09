import { resolve } from 'node:path';
import { config } from 'dotenv';
config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(process.cwd(), '../../.env') });

import { hash } from 'bcrypt';
import { PrismaClient, UserRole } from '@prisma/client';

const prisma = new PrismaClient();

async function bootstrap(): Promise<void> {
  const credentials = [
    { username: 'admin', displayName: 'Administrator', role: UserRole.ADMIN, env: 'BOOTSTRAP_ADMIN_PASSWORD' },
    { username: 'morning', displayName: 'Morning Shift', role: UserRole.CASHIER, env: 'BOOTSTRAP_MORNING_PASSWORD' },
    { username: 'night', displayName: 'Night Shift', role: UserRole.CASHIER, env: 'BOOTSTRAP_NIGHT_PASSWORD' },
  ] as const;
  const missing = credentials.filter(({ env }) => !process.env[env] || process.env[env]!.length < 12);
  if (missing.length) {
    throw new Error(`Set these environment variables to passwords of at least 12 characters: ${missing.map(({ env }) => env).join(', ')}`);
  }

  const existingCount = await prisma.user.count();
  if (existingCount !== 0) {
    throw new Error('Initial account setup is only allowed when no users exist.');
  }

  await prisma.$transaction(async (tx) => {
    for (const account of credentials) {
      const passwordHash = await hash(process.env[account.env]!, 12);
      await tx.user.create({
        data: {
          username: account.username,
          displayName: account.displayName,
          passwordHash,
          role: account.role,
        },
      });
    }
  });

  console.info('Initial administrator and two cashier accounts created.');
}

bootstrap()
  .catch((error: unknown) => {
    console.error('Account setup failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
