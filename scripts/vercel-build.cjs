// Build for Vercel (vercel.json "buildCommand"): shared contracts, Prisma client, database
// migrations (production deployments only), the API and the website.
const { execSync } = require('node:child_process');

function run(command, env = {}) {
  console.log(`\n> ${command}`);
  execSync(command, { stdio: 'inherit', env: { ...process.env, ...env } });
}

run('corepack pnpm --filter @christo-cafe/contracts build');
run('corepack pnpm --filter @christo-cafe/api exec prisma generate');
if (process.env.VERCEL_ENV === 'production') {
  // Migrations need a direct (not pooled) connection; Neon on Vercel provides DATABASE_URL_UNPOOLED.
  run('corepack pnpm --filter @christo-cafe/api migrate:prod', {
    DATABASE_URL: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  });
}
run('corepack pnpm --filter @christo-cafe/api build');
run('corepack pnpm --filter @christo-cafe/web build');
