const { cpSync, existsSync, rmSync } = require('node:fs');
const { resolve } = require('node:path');

const webBuild = resolve(__dirname, '../apps/web/dist');
const apiPublic = resolve(__dirname, '../apps/api/dist/public');

if (!existsSync(webBuild)) {
  throw new Error(`The frontend production build was not found: ${webBuild}`);
}

rmSync(apiPublic, { recursive: true, force: true });
cpSync(webBuild, apiPublic, { recursive: true });
console.info(`Copied the frontend production build to ${apiPublic}`);
