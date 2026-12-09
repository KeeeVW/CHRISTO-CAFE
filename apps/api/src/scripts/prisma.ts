import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from 'dotenv';

config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(process.cwd(), '../../.env') });

const prismaCli = resolve(process.cwd(), 'node_modules/prisma/build/index.js');
const result = spawnSync(process.execPath, [prismaCli, ...process.argv.slice(2)], {
  stdio: 'inherit',
  // CHECKPOINT_DISABLE stops the Prisma CLI from contacting the internet for update checks.
  env: { ...process.env, CHECKPOINT_DISABLE: '1' },
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
