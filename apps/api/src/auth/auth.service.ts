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

const ATTEMPT_WINDOW_MS = 15 * 60_000;
const MAX_FAILED_ATTEMPTS = 8;
const MAX_TRACKED_ATTEMPT_KEYS = 1_000;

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
      const current = state && now - state.firstAttemptAt < ATTEMPT_WINDOW_MS
        ? state
        : { count: 0, firstAttemptAt: now };
      current.count += 1;
      if (current.count >= MAX_FAILED_ATTEMPTS) current.lockedUntil = now + ATTEMPT_WINDOW_MS;
      this.pruneAttempts(now);
      this.attempts.set(key, current);
      throw new UnauthorizedException('Username or password is incorrect');
    }

    this.attempts.delete(key);
    // Expired sessions are otherwise only removed when presented again.
    await this.prisma.session.deleteMany({ where: { expiresAt: { lte: new Date(now) } } });
    const token = randomBytes(32).toString('base64url');
    const ttlHours = Number(process.env.SESSION_TTL_HOURS ?? 12);
    const expiresAt = new Date(now + (Number.isFinite(ttlHours) && ttlHours > 0 ? ttlHours : 12) * 60 * 60_000);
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

  private pruneAttempts(now: number): void {
    for (const [key, state] of this.attempts) {
      const active = (state.lockedUntil ?? 0) > now || now - state.firstAttemptAt < ATTEMPT_WINDOW_MS;
      if (!active) this.attempts.delete(key);
    }
    while (this.attempts.size >= MAX_TRACKED_ATTEMPT_KEYS) {
      const oldest = this.attempts.keys().next().value;
      if (oldest === undefined) break;
      this.attempts.delete(oldest);
    }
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
