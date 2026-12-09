import { hash } from 'bcrypt';
import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('AuthService local account login', () => {
  const userId = '2eb7b6df-d2d8-4e4c-a3c1-469b310b58d0';
  const password = 'Cafe-Test-Password-2026!';

  async function createService(role: 'ADMIN' | 'CASHIER', active = true) {
    const user = {
      id: userId,
      username: role === 'ADMIN' ? 'admin' : 'morning',
      displayName: role === 'ADMIN' ? 'Administrator' : 'Morning Cashier',
      role,
      active,
      passwordHash: await hash(password, 4),
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      session: {
        create: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaService;
    return { service: new AuthService(prisma), prisma, user };
  }

  it.each(['ADMIN', 'CASHIER'] as const)('authenticates an active %s account and creates a hashed local session', async (role) => {
    const { service, prisma, user } = await createService(role);

    const result = await service.login(user.username, password, '127.0.0.1');

    expect(result.user).toEqual({
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role,
      active: true,
    });
    expect(result.token).toHaveLength(43);
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { username: user.username } });
    expect(prisma.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id,
        tokenHash: expect.any(String),
        expiresAt: expect.any(Date),
      }),
    });
  });

  it('rejects an incorrect password without creating a session', async () => {
    const { service, prisma, user } = await createService('ADMIN');

    await expect(service.login(user.username, 'incorrect', '127.0.0.1'))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  it('rejects inactive users even when the password matches', async () => {
    const { service, prisma, user } = await createService('CASHIER', false);

    await expect(service.login(user.username, password, '127.0.0.1'))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.session.create).not.toHaveBeenCalled();
  });
});
