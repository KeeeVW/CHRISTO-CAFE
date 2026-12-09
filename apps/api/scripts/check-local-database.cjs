const envFile = process.env.CHRISTO_CAFE_ENV_FILE;
let prisma;

async function main() {
  try {
    if (!envFile) {
      const error = new Error('The application environment file is missing.');
      error.code = 'MISSING_ENV_FILE';
      throw error;
    }

    const dotenvResult = require('dotenv').config({ path: envFile, override: true });
    if (dotenvResult.error) {
      const error = new Error('The application environment file could not be read.');
      error.code = 'ENV_FILE_READ_FAILED';
      throw error;
    }

    const databaseUrl = new URL(process.env.DATABASE_URL);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(databaseUrl.hostname)) {
      const error = new Error('The database URL is not local.');
      error.code = 'NON_LOCAL_DATABASE_URL';
      throw error;
    }

    const { PrismaClient } = require('@prisma/client');
    prisma = new PrismaClient();
    await prisma.$queryRawUnsafe('SELECT 1');
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : error?.name ?? 'UNKNOWN';
    console.error(`Database check failed (${code})`);
    process.exitCode = 1;
  } finally {
    if (prisma) {
      await prisma.$disconnect().catch(() => {});
    }
  }
}

void main();
