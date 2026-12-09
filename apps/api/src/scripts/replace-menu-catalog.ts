import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';

type CatalogRow = { category: string; name: string; priceMinor: number | null };

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      cells.push(cell);
      cell = '';
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error('Catalog CSV contains an unclosed quoted field');
  cells.push(cell);
  return cells;
}

async function readCatalog(): Promise<CatalogRow[]> {
  const file = resolve(process.cwd(), '../../data/product-catalog-ar.csv');
  const contents = await readFile(file, 'utf8');
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  if (lines.shift() !== 'Category,Product,PriceEGP') {
    throw new Error('Catalog CSV header is invalid');
  }
  const rows = lines.map((line, index) => {
    const [category, name, rawPrice, ...extra] = parseCsvLine(line);
    if (!category?.trim() || !name?.trim() || extra.length) {
      throw new Error(`Catalog CSV row ${index + 2} is invalid`);
    }
    const price = rawPrice?.trim() ?? '';
    if (price && !/^\d+(?:\.\d{1,2})?$/.test(price)) {
      throw new Error(`Catalog CSV row ${index + 2} has an invalid price`);
    }
    return {
      category: category.trim(),
      name: name.trim(),
      priceMinor: price ? Math.round(Number(price) * 100) : null,
    };
  });
  if (rows.length !== 173) throw new Error(`Expected 173 catalog rows; found ${rows.length}`);
  const uniqueNames = new Set(rows.map(({ category, name }) => `${category}\0${name}`));
  if (uniqueNames.size !== rows.length) {
    throw new Error('Catalog CSV contains a duplicate product name within the same category');
  }
  return rows;
}

async function main(): Promise<void> {
  const root = resolve(process.cwd(), '../..');
  config({ path: process.env.CHRISTO_CAFE_ENV_FILE ?? resolve(root, '.env') });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not configured');
  const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  if (!databaseName) throw new Error('DATABASE_URL does not specify a database name');

  const rows = await readCatalog();
  const categories = [...new Set(rows.map(({ category }) => category))];
  const priced = rows.filter(({ priceMinor }) => priceMinor !== null).length;
  const prisma = new PrismaClient();
  try {
    const existingProducts = await prisma.product.findMany({
      where: {
        OR: rows.map(({ category, name }) => ({
          name: { equals: name, mode: 'insensitive' },
          category: { is: { name: category } },
        })),
      },
      select: { id: true, name: true, active: true },
    });
    if (existingProducts.length) {
      throw new Error(
        `Import stopped: product-name conflicts exist (${existingProducts.map(({ name }) => name).join(', ')}). Review these products before replacing the catalog.`,
      );
    }

    console.log(JSON.stringify({
      database: databaseName,
      categories: categories.length,
      products: rows.length,
      pricedProducts: priced,
      unpricedProducts: rows.length - priced,
      operation: 'archive existing products/categories and add this catalog; preserve users, sales, returns, inventory, and backups',
    }, null, 2));
    if (!process.argv.includes('--apply')) {
      console.log('Dry run only. No database changes were made. Pass --apply to continue.');
      return;
    }

    const prompt = createInterface({ input: stdin, output: stdout });
    let confirmation: string;
    try {
      confirmation = await prompt.question(`Type the database name "${databaseName}" to apply: `);
    } finally {
      prompt.close();
    }
    if (confirmation !== databaseName) throw new Error('Database confirmation did not match; no changes were made');

    const result = await prisma.$transaction(async (tx) => {
      const admin = await tx.user.findFirst({
        where: { role: 'ADMIN', active: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (!admin) throw new Error('No active administrator account exists for the audit record');

      const archivedProducts = await tx.product.updateMany({
        where: { active: true },
        data: { active: false },
      });
      const archivedCategories = await tx.category.updateMany({
        where: { active: true },
        data: { active: false },
      });

      const categoryIds = new Map<string, string>();
      for (const [sortOrder, name] of categories.entries()) {
        const category = await tx.category.upsert({
          where: { name },
          update: { active: true, sortOrder },
          create: { name, active: true, sortOrder },
          select: { id: true },
        });
        categoryIds.set(name, category.id);
      }

      const createdProducts = await tx.product.createMany({
        data: rows.map(({ category, name, priceMinor }) => ({
          name,
          categoryId: categoryIds.get(category)!,
          basePriceMinor: priceMinor,
          active: true,
        })),
      });
      await tx.auditEvent.create({
        data: {
          actorId: admin.id,
          action: 'MENU_CATALOG_REPLACED',
          entityType: 'ProductCatalog',
          entityId: 'arabic-menu-catalog',
          details: {
            categories: categories.length,
            products: createdProducts.count,
            productsWithPrice: priced,
            productsWithoutPrice: rows.length - priced,
            archivedProducts: archivedProducts.count,
            archivedCategories: archivedCategories.count,
          },
          occurredAt: new Date(),
        },
      });

      return {
        archivedProducts: archivedProducts.count,
        archivedCategories: archivedCategories.count,
        activeProductsAdded: createdProducts.count,
        activeCategoriesAdded: categories.length,
      };
    }, { timeout: 60_000 });
    console.log(JSON.stringify({ database: databaseName, result }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
