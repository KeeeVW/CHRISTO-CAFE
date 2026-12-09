// Creates (if needed) and migrates the isolated integration-test database.
// `prisma migrate deploy` creates the database when it does not exist and only
// applies pending migrations; it never resets data.
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const { testDatabaseUrl } = require('../test/test-database.cjs');

const url = testDatabaseUrl();
const prismaCli = resolve(__dirname, '../node_modules/prisma/build/index.js');
const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', resolve(__dirname, '../prisma/schema.prisma')], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url, CHECKPOINT_DISABLE: '1' },
});
if (result.status !== 0) {
  console.error('Could not prepare the integration-test database.');
  process.exit(result.status ?? 1);
}
console.info(`Integration-test database ready: ${new URL(url).pathname.slice(1)}`);
