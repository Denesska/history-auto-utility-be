import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CookieOptions, Response } from 'express';
import { SessionContext } from '../../common/context/session-context';
import { AuthService } from './auth.service';
import {
  ALLOWED_LOGIN_ORIGINS,
  isMobileLoginOrigin,
  mobileReturnBase,
} from './auth.constants';

export interface SessionUser {
  id?: number;
  google_id: string;
  email: string;
  is_company_managed?: boolean;
}

/** Turns an authenticated identity into a session — the same one for every sign-in provider. */
@Injectable()
export class AuthSessionService {
  readonly cookieConfig: CookieOptions;

  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {
    this.cookieConfig = {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
      domain: this.configService.get<string>('COOKIE_DOMAIN', 'api.denhau.ro'),
      maxAge: 24 * 60 * 60 * 1000,
    };
  }

  /** Issues and stores the tokens and sets the web cookie. Callers enforce the company-account rule first. */
  async issue(
    user: SessionUser,
    contextType: 'personal' | 'business',
    res: Response,
  ): Promise<{ accessToken: string; ctx: SessionContext }> {
    const ctx: SessionContext =
      contextType === 'business'
        ? await this.authService.resolveBusinessContext(user.id)
        : { type: 'personal' };
    const accessToken = this.authService.generateAccessToken(user, ctx);
    const refreshToken = this.authService.generateRefreshToken(
      user.google_id,
      ctx,
    );
    await this.authService.saveRefreshToken(user.google_id, refreshToken);
    res.cookie('access_token', accessToken, this.cookieConfig);
    return { accessToken, ctx };
  }

  /** Frontend base URL for a login that started from `loginOrigin`; only allow-listed origins are honoured. */
  returnBase(loginOrigin: string | undefined): string {
    return loginOrigin &&
      (ALLOWED_LOGIN_ORIGINS as readonly string[]).includes(loginOrigin)
      ? loginOrigin
      : this.configService.get<string>('FE_BASE_URL', 'http://localhost:4200');
  }

  /** End of a browser sign-in: web gets the cookie, the mobile apps get the token in the return link. */
  async issueAndRedirect(
    user: SessionUser,
    contextType: 'personal' | 'business',
    loginOrigin: string | undefined,
    res: Response,
  ): Promise<void> {
    res.clearCookie('access_token', this.cookieConfig);
    const feBaseUrl = this.returnBase(loginOrigin);

    // Company-managed accounts never get a personal environment. Reported to
    // the frontend as a query param on the login page (no tokens issued).
    if (contextType === 'personal' && user.is_company_managed) {
      res.redirect(
        `${mobileReturnBase(feBaseUrl)}/auth/login?error=company_account_personal_login`,
      );
      return;
    }

    const { accessToken } = await this.issue(user, contextType, res);

    if (isMobileLoginOrigin(loginOrigin)) {
      res.redirect(
        `${mobileReturnBase(feBaseUrl)}/auth/token?token=${encodeURIComponent(accessToken)}`,
      );
      return;
    }

    // The garage is the landing page (there is no /main/overview route).
    res.redirect(`${feBaseUrl}/main/cars`);
  }
}
