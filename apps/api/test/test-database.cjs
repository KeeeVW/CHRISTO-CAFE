// Resolves the isolated database used by the integration tests.
// It is always a separate database whose name ends in "_test", on this computer,
// so tests can never touch the business database.
const { resolve } = require('node:path');
const { config } = require('dotenv');

function testDatabaseUrl() {
  config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(__dirname, '../../../.env'), quiet: true });
  const source = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!source) throw new Error('Set DATABASE_URL (or TEST_DATABASE_URL) in the project .env file.');
  const url = new URL(source);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Integration tests only run against a PostgreSQL server on this computer.');
  }
  if (!process.env.TEST_DATABASE_URL) {
    url.pathname = `${url.pathname.replace(/^\//, '')}_test`;
  }
  const name = url.pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run integration tests against "${name}": the database name must end with _test.`);
  }
  return url.toString();
}

module.exports = { testDatabaseUrl };
