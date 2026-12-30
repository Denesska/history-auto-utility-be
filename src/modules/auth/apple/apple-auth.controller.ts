import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Logger,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CookieOptions, Request, Response } from 'express';
import { Scope } from '../../../common/context/scope.decorator';
import { FeatureAccessService } from '../../../common/features/feature-access.service';
import { SkipLegalConsent } from '../../legal/skip-legal-consent.decorator';
import { AuthSessionService } from '../auth-session.service';
import { isMobileLoginOrigin, mobileReturnBase } from '../auth.constants';
import { AppleConfig, APPLE_ISSUER, appleNotConfigured } from './apple.config';
import { AppleAccountService, AppleName } from './apple-account.service';
import { AppleStateService } from './apple-state.service';
import { AppleTokenService } from './apple-token.service';
import { appleTokenInvalid, AppleTokenVerifier } from './apple-token.verifier';
import { AppleNativeLoginDto } from './dto/apple-native-login.dto';

const FLOW_COOKIE = 'apple_flow';
/** SameSite=None because Apple returns with a cross-site form POST, which Lax cookies don't join. */
const FLOW_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'none',
  path: '/api/auth/apple',
};

/** Error codes the login screen has its own text for; anything else is reported as `apple_failed`. */
const LOGIN_ERRORS: Record<string, string> = {
  APPLE_EMAIL_REQUIRED: 'apple_email_required',
  APPLE_EMAIL_UNVERIFIED: 'apple_email_unverified',
  APPLE_ACCOUNT_CONFLICT: 'apple_account_conflict',
  ACCOUNT_DISABLED: 'account_disabled',
  COMPANY_ACCOUNT_PERSONAL_LOGIN: 'company_account_personal_login',
};

/**
 * Sign in with Apple. iOS uses the system sheet (`challenge` + `native`); web and Android use the
 * browser redirect (`GET apple` + `apple/callback`), which ends exactly like Google sign-in.
 */
@SkipLegalConsent()
@ApiTags('auth')
@Controller('auth/apple')
export class AppleAuthController {
  private readonly logger = new Logger(AppleAuthController.name);

  constructor(
    private readonly appleConfig: AppleConfig,
    private readonly verifier: AppleTokenVerifier,
    private readonly tokens: AppleTokenService,
    private readonly states: AppleStateService,
    private readonly accounts: AppleAccountService,
    private readonly sessions: AuthSessionService,
    private readonly featureAccess: FeatureAccessService,
  ) {}

  @Get('status')
  @Scope('any')
  @ApiOperation({ summary: 'Which Sign in with Apple flows are configured' })
  status(): { native: boolean; web: boolean } {
    return {
      native: !!this.appleConfig.nativeClientId,
      web: !!this.appleConfig.web,
    };
  }

  @Get()
  @Scope('any')
  @ApiOperation({
    summary:
      'Start the Sign in with Apple redirect flow (?context=personal|business&origin=)',
  })
  start(
    @Query('context') context: string,
    @Query('origin') origin: string,
    @Res() res: Response,
  ): void {
    const web = this.appleConfig.requireWeb();
    const { flow, cookie } = this.states.createWebFlow(
      context === 'business' ? 'business' : 'personal',
      origin,
    );
    res.cookie(FLOW_COOKIE, cookie, {
      ...FLOW_COOKIE_OPTIONS,
      maxAge: 10 * 60 * 1000,
    });
    const params = new URLSearchParams({
      client_id: web.clientId,
      redirect_uri: web.redirectUri,
      response_type: 'code id_token',
      response_mode: 'form_post',
      scope: 'name email',
      state: flow.state,
      nonce: flow.nonce,
    });
    // Apple wants %20 between scopes, not the "+" of form encoding.
    res.redirect(
      `${APPLE_ISSUER}/auth/authorize?${params.toString().replace(/\+/g, '%20')}`,
    );
  }

  @Post('callback')
  @Scope('any')
  @ApiOperation({ summary: 'Apple form_post return of the redirect flow' })
  async callback(
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const web = this.appleConfig.requireWeb();
    const cookie = req.cookies?.[FLOW_COOKIE] as string | undefined;
    res.clearCookie(FLOW_COOKIE, FLOW_COOKIE_OPTIONS);
    let origin: string | undefined;

    try {
      const flow = this.states.readWebFlow(cookie, body?.['state']);
      origin = flow.origin;

      if (body['error']) {
        // Cancelling is not an error: back to the login screen without a message.
        this.redirectToLogin(
          res,
          origin,
          body['error'] === 'user_cancelled_authorize' ? null : 'apple_failed',
        );
        return;
      }
      if (typeof body['id_token'] !== 'string') throw appleTokenInvalid();

      const identity = await this.verifier.verify(
        body['id_token'],
        web.clientId,
        flow.nonce,
      );
      this.states.consume(flow.nonce);
      const user = await this.accounts.resolve(
        identity,
        parseAppleUser(body['user']),
      );
      const code = typeof body['code'] === 'string' ? body['code'] : undefined;
      await this.tokens.storeFromCode(
        user.id,
        identity.sub,
        web.clientId,
        code,
        web.redirectUri,
      );
      await this.sessions.issueAndRedirect(user, flow.context, origin, res);
    } catch (error) {
      this.logger.warn(
        `Apple redirect sign-in failed: ${(error as Error).message}`,
      );
      const code =
        error instanceof HttpException
          ? (error.getResponse() as { code?: string }).code
          : undefined;
      this.redirectToLogin(
        res,
        origin,
        LOGIN_ERRORS[code ?? ''] ?? 'apple_failed',
      );
    }
  }

  @Get('challenge')
  @Scope('any')
  @ApiOperation({ summary: 'Nonce for a native iOS Sign in with Apple' })
  challenge(): { nonce: string; challenge: string } {
    if (!this.appleConfig.nativeClientId) throw appleNotConfigured();
    return this.states.createNativeChallenge();
  }

  @Post('native')
  @Scope('any')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Exchange the identity token of the iOS system sheet for a session',
  })
  async native(
    @Body() dto: AppleNativeLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{
    accessToken: string;
    ctx: unknown;
    enabled_features: string[];
  }> {
    const clientId = this.appleConfig.requireNativeClientId();
    // A plain HTML form on another site must not be able to sign a browser in (login CSRF).
    if (!req.is('application/json'))
      throw new BadRequestException('JSON body required');

    const nonce = this.states.readNativeChallenge(dto.challenge);
    const identity = await this.verifier.verify(
      dto.identityToken,
      clientId,
      nonce,
    );
    this.states.consume(nonce);
    const user = await this.accounts.resolve(identity, {
      firstName: dto.givenName,
      lastName: dto.familyName,
    });
    const context = dto.context === 'business' ? 'business' : 'personal';
    if (context === 'personal' && user.is_company_managed) {
      throw new ForbiddenException({
        code: 'COMPANY_ACCOUNT_PERSONAL_LOGIN',
        message: 'This is a company account',
      });
    }
    await this.tokens.storeFromCode(
      user.id,
      identity.sub,
      clientId,
      dto.authorizationCode,
    );
    const { accessToken, ctx } = await this.sessions.issue(user, context, res);
    return {
      accessToken,
      ctx,
      enabled_features: await this.featureAccess.enabledFeatures(ctx),
    };
  }

  /** The Android app only intercepts `/auth/token`, so mobile errors return through that path too. */
  private redirectToLogin(
    res: Response,
    origin: string | undefined,
    error: string | null,
  ): void {
    const base = mobileReturnBase(this.sessions.returnBase(origin));
    const path = isMobileLoginOrigin(origin) ? '/auth/token' : '/auth/login';
    res.redirect(`${base}${path}${error ? `?error=${error}` : ''}`);
  }
}

/** Apple posts the name once, as a JSON string in `user`. */
function parseAppleUser(value: unknown): AppleName {
  if (typeof value !== 'string') return {};
  try {
    return (JSON.parse(value) as { name?: AppleName })?.name ?? {};
  } catch {
    return {};
  }
}
