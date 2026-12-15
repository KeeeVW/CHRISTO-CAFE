import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_ROUTE } from './auth.decorators';
import type { AuthenticatedRequest } from './auth.types';
import { isAllowedMutatingOrigin } from './allowed-origins';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    const host = typeof request.headers.host === 'string' ? request.headers.host : undefined;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      if (!isAllowedMutatingOrigin(origin, host)) {
        throw new UnauthorizedException('Request origin was not accepted');
      }
    }
    if (isPublic) return true;

    const rawToken = request.cookies?.cafe_session;
    if (typeof rawToken !== 'string' || rawToken.length < 32) {
      throw new UnauthorizedException('Sign in is required');
    }

    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const session = await this.prisma.session.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    const now = new Date();
    const idleMinutes = Number(process.env.ADMIN_IDLE_MINUTES ?? 10);
    // Administrator sessions end after a period without any request (the page also signs out on
    // its own after the same time without mouse or keyboard activity).
    const idleExpired = session?.user.role === 'ADMIN'
      && Number.isFinite(idleMinutes) && idleMinutes > 0
      && now.getTime() - session.lastSeenAt.getTime() > idleMinutes * 60_000;
    if (!session || session.expiresAt <= now || !session.user.active || idleExpired) {
      if (session) {
        await this.prisma.session.deleteMany({ where: { id: session.id } });
      }
      throw new UnauthorizedException('Your session has expired');
    }
    if (now.getTime() - session.lastSeenAt.getTime() > 30_000) {
      await this.prisma.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: now } });
    }

    request.user = {
      id: session.user.id,
      username: session.user.username,
      displayName: session.user.displayName,
      role: session.user.role,
      active: session.user.active,
    };
    return true;
  }
}
