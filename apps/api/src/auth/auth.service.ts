import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, createHash } from 'node:crypto';
import { compare } from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from './auth.types';

type AttemptState = { count: number; firstAttemptAt: number; lockedUntil?: number };

@Injectable()
export class AuthService {
  private readonly attempts = new Map<string, AttemptState>();

  constructor(private readonly prisma: PrismaService) {}

  async login(
    username: string,
    password: string,
    ip: string,
  ): Promise<{ token: string; user: AuthenticatedUser; expiresAt: Date }> {
    const normalizedUsername = username.trim().toLowerCase();
    const key = `${ip}:${normalizedUsername}`;
    const now = Date.now();
    const state = this.attempts.get(key);
    if (state?.lockedUntil && state.lockedUntil > now) {
      throw new HttpException('Too many sign-in attempts. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const user = await this.prisma.user.findUnique({
      where: { username: normalizedUsername },
    });
    const passwordMatches = user ? await compare(password, user.passwordHash) : false;
    if (!user || !user.active || !passwordMatches) {
      const current = state && now - state.firstAttemptAt < 15 * 60_000
        ? state
        : { count: 0, firstAttemptAt: now };
      current.count += 1;
      if (current.count >= 8) current.lockedUntil = now + 15 * 60_000;
      this.attempts.set(key, current);
      throw new UnauthorizedException('Username or password is incorrect');
    }

    this.attempts.delete(key);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now + Number(process.env.SESSION_TTL_HOURS ?? 12) * 60 * 60_000);
    await this.prisma.session.create({
      data: {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        userId: user.id,
        expiresAt,
      },
    });
    return {
      token,
      expiresAt,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        active: user.active,
      },
    };
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await this.prisma.session.deleteMany({ where: { tokenHash } });
  }

  async sessionInfo(user: AuthenticatedUser): Promise<AuthenticatedUser> {
    return user;
  }
}
