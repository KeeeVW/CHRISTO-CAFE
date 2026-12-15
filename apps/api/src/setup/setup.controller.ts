import { Body, ConflictException, Controller, ForbiddenException, HttpCode, Post } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Public } from '../auth/auth.decorators';
import { ZodPipe } from '../auth/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';

/**
 * One-time initial load of a NEW hosted database: the accounts (with their existing password
 * hashes) and the menu, copied from the cafe computer. Refused once any account exists, and
 * only accepted with the token whose SHA-256 is below (the token itself never leaves that
 * computer). Remove this controller after the first load.
 */
const SETUP_TOKEN_SHA256 = '7b697800aba4ea8ad33f777675efebabd677bf798e8d1e2a8d799a004c220d01';

const uuid = z.string().uuid();
const setupSchema = z.object({
  token: z.string().min(20).max(200),
  users: z.array(z.object({
    username: z.string().min(1).max(64),
    displayName: z.string().min(1).max(120),
    role: z.enum(['ADMIN', 'CASHIER']),
    passwordHash: z.string().regex(/^\$2[aby]\$\d{2}\$.{53}$/),
  })).min(1).max(20),
  categories: z.array(z.object({
    id: uuid,
    name: z.string().min(1).max(100),
    sortOrder: z.number().int(),
    active: z.boolean(),
  })).max(500),
  products: z.array(z.object({
    id: uuid,
    name: z.string().min(1).max(160),
    sku: z.string().max(64).nullable(),
    description: z.string().max(500).nullable(),
    categoryId: uuid.nullable(),
    basePriceMinor: z.number().int().nonnegative().nullable(),
    active: z.boolean(),
  })).max(5000),
});
type SetupBody = z.infer<typeof setupSchema>;

function tokenMatches(token: string): boolean {
  const actual = createHash('sha256').update(token).digest();
  return timingSafeEqual(actual, Buffer.from(SETUP_TOKEN_SHA256, 'hex'));
}

@Controller('setup')
export class SetupController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Post('initial-load')
  @HttpCode(200)
  async initialLoad(@Body(new ZodPipe(setupSchema)) body: SetupBody) {
    if (!tokenMatches(body.token)) throw new ForbiddenException('Setup is not available');
    return this.prisma.$transaction(async (tx) => {
      if ((await tx.user.count()) > 0) throw new ConflictException('Setup was already done');
      if ((await tx.product.count()) > 0 || (await tx.category.count()) > 0) {
        throw new ConflictException('The menu already exists');
      }
      await tx.user.createMany({ data: body.users });
      await tx.category.createMany({ data: body.categories });
      await tx.product.createMany({ data: body.products });
      return { users: body.users.length, categories: body.categories.length, products: body.products.length };
    });
  }
}
