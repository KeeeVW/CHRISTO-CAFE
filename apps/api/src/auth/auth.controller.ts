import { Controller, Get, HttpCode, Ip, Post, Req, Res, Body } from '@nestjs/common';
import type { Request, Response } from 'express';
import { loginSchema, type SafeUser } from '@christo-cafe/contracts';
import { AuthService } from './auth.service';
import { CurrentUser, Public } from './auth.decorators';
import type { AuthenticatedUser } from './auth.types';
import { ZodPipe } from './zod.pipe';

// Hosted deployments (Vercel) are always HTTPS, so the session cookie is Secure there.
function secureCookies(): boolean {
  return process.env.COOKIE_SECURE === 'true' || process.env.VERCEL === '1';
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(loginSchema)) body: { username: string; password: string },
    @Ip() ip: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ user: SafeUser; expiresAt: string }> {
    const result = await this.auth.login(body.username, body.password, ip);
    const maxAge = result.expiresAt.getTime() - Date.now();
    response.cookie('cafe_session', result.token, {
      httpOnly: true,
      secure: secureCookies(),
      sameSite: 'strict',
      path: '/',
      maxAge,
    });
    return { user: result.user, expiresAt: result.expiresAt.toISOString() };
  }

  @Get('me')
  async me(@CurrentUser() user: AuthenticatedUser): Promise<SafeUser> {
    return this.auth.sessionInfo(user);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.logout(request.cookies?.cafe_session);
    response.clearCookie('cafe_session', {
      httpOnly: true,
      secure: secureCookies(),
      sameSite: 'strict',
      path: '/',
    });
  }
}
