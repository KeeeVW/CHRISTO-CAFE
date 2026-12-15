/*
 * Copies only the menu (categories, products, prices and product options) from one
 * CHRISTO CAFE database to another (e.g. this computer to the hosted one). Sales, shifts,
 * users, expenses, inventory and every other record stay where they are.
 *
 *   node catalog-transfer.cjs export <file.json>   read this computer's menu (no changes)
 *   node catalog-transfer.cjs import <file.json>   add it to a NEW, empty system
 *
 * The database comes from DATABASE_URL, or from the file named by CHRISTO_CAFE_ENV_FILE.
 * Test leftovers named "TEST ... <14-digit timestamp>" are not exported.
 */
const { readFileSync, writeFileSync } = require('node:fs');

if (!process.env.DATABASE_URL && process.env.CHRISTO_CAFE_ENV_FILE) {
  require('dotenv').config({ path: process.env.CHRISTO_CAFE_ENV_FILE, quiet: true });
}
const { PrismaClient } = require('@prisma/client');

const [mode, file] = process.argv.slice(2);
const TEST_LEFTOVER = /^TEST .* \d{14}$/;

async function exportCatalog(prisma) {
  const categories = await prisma.category.findMany({
    select: { id: true, name: true, sortOrder: true, active: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const products = (await prisma.product.findMany({
    select: {
      id: true, name: true, sku: true, description: true, categoryId: true, basePriceMinor: true, active: true,
      options: { select: { id: true, name: true, priceAdjustmentMinor: true, active: true } },
    },
    orderBy: { name: 'asc' },
  })).filter((product) => !TEST_LEFTOVER.test(product.name));
  const catalog = { format: 'christo-cafe-catalog', version: 1, exportedAt: new Date().toISOString(), categories, products };
  writeFileSync(file, JSON.stringify(catalog, null, 2), 'utf8');
  const priced = products.filter((product) => product.basePriceMinor !== null).length;
  console.log(JSON.stringify({ categories: categories.length, products: products.length, priced, options: products.reduce((sum, p) => sum + p.options.length, 0) }));
}

async function importCatalog(prisma) {
  const catalog = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  if (catalog.format !== 'christo-cafe-catalog' || catalog.version !== 1) {
    throw new Error('This is not a CHRISTO CAFE products file.');
  }
  await prisma.$transaction(async (tx) => {
    if ((await tx.product.count()) > 0 || (await tx.category.count()) > 0) {
      throw new Error('This system already has products. The products file was not imported, to avoid duplicates.');
    }
    await tx.category.createMany({ data: catalog.categories });
    await tx.product.createMany({
      data: catalog.products.map(({ options, ...product }) => product),
    });
    await tx.productOption.createMany({
      data: catalog.products.flatMap((product) => product.options.map((option) => ({ ...option, productId: product.id }))),
    });
  });
  console.log(JSON.stringify({ categories: catalog.categories.length, products: catalog.products.length }));
}

(async () => {
  if (!['export', 'import'].includes(mode) || !file) {
    throw new Error('Usage: node catalog-transfer.cjs export|import <file.json>');
  }
  const prisma = new PrismaClient();
  try {
    await (mode === 'export' ? exportCatalog(prisma) : importCatalog(prisma));
  } finally {
    await prisma.$disconnect();
  }
})().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
