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
    if (!session || session.expiresAt <= new Date() || !session.user.active) {
      if (session) {
        await this.prisma.session.delete({ where: { id: session.id } });
      }
      throw new UnauthorizedException('Your session has expired');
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
