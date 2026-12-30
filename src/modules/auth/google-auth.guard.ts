import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Request, Response } from 'express';
import { ALLOWED_LOGIN_ORIGINS } from './auth.constants';

@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    const origin = request.query.origin as string;
    if (
      origin &&
      (ALLOWED_LOGIN_ORIGINS as readonly string[]).includes(origin)
    ) {
      response.cookie('login_origin', origin, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 5 * 60 * 1000,
        path: '/',
      });
    }

    // Requested login context (?context=personal|business) survives the Google
    // round-trip in a short-lived cookie, same mechanism as login_origin.
    const requested = request.query.context as string;
    response.cookie(
      'login_ctx',
      requested === 'business' ? 'business' : 'personal',
      {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 5 * 60 * 1000,
        path: '/',
      },
    );

    return super.canActivate(context) as Promise<boolean>;
  }
}
