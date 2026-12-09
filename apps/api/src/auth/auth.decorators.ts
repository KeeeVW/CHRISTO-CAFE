import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthenticatedRequest, AuthenticatedUser } from './auth.types';

export const PUBLIC_ROUTE = 'isPublic';
export const REQUIRED_ROLES = 'requiredRoles';

export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const Roles = (...roles: AuthenticatedUser['role'][]) => SetMetadata(REQUIRED_ROLES, roles);

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) {
      throw new Error('Authenticated user is unavailable');
    }
    return request.user;
  },
);
