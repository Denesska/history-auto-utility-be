import { AppleAuthController } from './apple-auth.controller';
import { AppleStateService } from './apple-state.service';
import { AuthSessionService } from '../auth-session.service';
import { fakeConfig, jwt } from './apple-test.util';

describe('AppleAuthController', () => {
  const env = {
    JWT_ACCESS_SECRET: 'access-secret',
    FE_BASE_URL: 'https://app.denhau.ro',
  };
  const states = new AppleStateService(jwt, fakeConfig(env));
  const user = {
    id: 7,
    google_id: 'apple:u',
    email: 'ana@example.com',
    is_company_managed: false,
  };
  let appleConfig: any;
  let verifier: { verify: jest.Mock };
  let tokens: { storeFromCode: jest.Mock };
  let accounts: { resolve: jest.Mock };
  let authService: Record<string, jest.Mock>;
  let controller: AppleAuthController;
  let res: { cookie: jest.Mock; clearCookie: jest.Mock; redirect: jest.Mock };

  beforeEach(() => {
    appleConfig = {
      nativeClientId: 'com.example.app',
      web: {
        clientId: 'com.example.web',
        redirectUri: 'https://api.example.test/api/auth/apple/callback',
      },
      requireWeb() {
        return this.web;
      },
      requireNativeClientId() {
        return this.nativeClientId;
      },
    };
    verifier = {
      verify: jest
        .fn()
        .mockResolvedValue({
          sub: 's',
          email: user.email,
          emailVerified: true,
        }),
    };
    tokens = { storeFromCode: jest.fn() };
    accounts = { resolve: jest.fn().mockResolvedValue(user) };
    authService = {
      generateAccessToken: jest.fn().mockReturnValue('access-1'),
      generateRefreshToken: jest.fn().mockReturnValue('refresh-1'),
      saveRefreshToken: jest.fn(),
      resolveBusinessContext: jest
        .fn()
        .mockResolvedValue({ type: 'business', orgId: 3 }),
    };
    res = { cookie: jest.fn(), clearCookie: jest.fn(), redirect: jest.fn() };
    controller = new AppleAuthController(
      appleConfig,
      verifier as any,
      tokens as any,
      states,
      accounts as any,
      new AuthSessionService(authService as any, fakeConfig(env)),
      { enabledFeatures: jest.fn().mockResolvedValue([]) } as any,
    );
  });

  /** Runs GET /auth/apple and returns what a browser would carry to the callback. */
  const start = (origin?: string, context = 'personal') => {
    controller.start(context, origin, res as any);
    const url = new URL(res.redirect.mock.calls[0][0]);
    const [, cookie, options] = res.cookie.mock.calls[0];
    res.redirect.mockClear();
    res.cookie.mockClear();
    return { url, cookie, options };
  };
  const callback = (
    cookie: string | undefined,
    body: Record<string, unknown>,
  ) =>
    controller.callback(
      body,
      { cookies: { apple_flow: cookie } } as any,
      res as any,
    );
  const target = () => res.redirect.mock.calls[0][0];

  it('starts with state and nonce in a cross-site capable cookie', () => {
    const { url, options } = start('https://app.denhau.ro');
    expect(url.origin + url.pathname).toBe(
      'https://appleid.apple.com/auth/authorize',
    );
    expect(url.searchParams.get('response_mode')).toBe('form_post');
    expect(url.searchParams.get('scope')).toBe('name email');
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('nonce')).toBeTruthy();
    expect(options).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'none',
    });
  });

  it.each([
    ['https://app.denhau.ro', 'https://app.denhau.ro/main/cars'],
    ['https://localhost', 'https://localhost/auth/token?token=access-1'],
    ['capacitor://localhost', 'ro.denhau.hau:///auth/token?token=access-1'],
    ['https://evil.example', 'https://app.denhau.ro/main/cars'],
  ])('ends a sign-in from %s like Google does', async (origin, expected) => {
    const { url, cookie } = start(origin);
    await callback(cookie, {
      state: url.searchParams.get('state'),
      id_token: 't',
      code: 'c',
      user: '{"name":{"firstName":"Ana"}}',
    });
    expect(target()).toBe(expected);
    expect(verifier.verify).toHaveBeenCalledWith(
      't',
      'com.example.web',
      url.searchParams.get('nonce'),
    );
    expect(accounts.resolve).toHaveBeenCalledWith(expect.anything(), {
      firstName: 'Ana',
    });
    expect(authService.saveRefreshToken).toHaveBeenCalledWith(
      'apple:u',
      'refresh-1',
    );
  });

  it('refuses a wrong state, a missing cookie and a replayed nonce', async () => {
    const { url, cookie } = start('https://app.denhau.ro');
    const good = { state: url.searchParams.get('state'), id_token: 't' };
    for (const [c, body] of [
      [cookie, { ...good, state: 'forged' }],
      [undefined, good],
    ] as const) {
      res.redirect.mockClear();
      await callback(c, body);
      expect(target()).toBe(
        'https://app.denhau.ro/auth/login?error=apple_failed',
      );
    }
    expect(verifier.verify).not.toHaveBeenCalled();
    await callback(cookie, good);
    res.redirect.mockClear();
    await callback(cookie, good);
    expect(target()).toContain('error=apple_failed');
  });

  it('returns silently on cancel', async () => {
    const { url, cookie } = start('https://localhost');
    await callback(cookie, {
      state: url.searchParams.get('state'),
      error: 'user_cancelled_authorize',
    });
    expect(target()).toBe('https://localhost/auth/token');
  });

  it('reports a linking refusal to the login screen', async () => {
    const { ConflictException } = await import('@nestjs/common');
    accounts.resolve.mockRejectedValue(
      new ConflictException({ code: 'APPLE_ACCOUNT_CONFLICT' }),
    );
    const { url, cookie } = start('capacitor://localhost');
    await callback(cookie, {
      state: url.searchParams.get('state'),
      id_token: 't',
    });
    expect(target()).toBe(
      'ro.denhau.hau:///auth/token?error=apple_account_conflict',
    );
  });

  it('keeps company accounts out of the personal context in the redirect flow', async () => {
    accounts.resolve.mockResolvedValue({ ...user, is_company_managed: true });
    const { url, cookie } = start('https://app.denhau.ro');
    await callback(cookie, {
      state: url.searchParams.get('state'),
      id_token: 't',
    });
    expect(target()).toBe(
      'https://app.denhau.ro/auth/login?error=company_account_personal_login',
    );
    expect(authService.saveRefreshToken).not.toHaveBeenCalled();
  });

  const nativeReq = { is: () => 'application/json' } as any;

  it('signs in natively, once per challenge', async () => {
    const { nonce, challenge } = controller.challenge();
    const dto = {
      identityToken: 't',
      challenge,
      authorizationCode: 'c',
      context: 'business' as const,
      givenName: 'Ana',
    };
    await expect(
      controller.native(dto, nativeReq, res as any),
    ).resolves.toMatchObject({ accessToken: 'access-1' });
    expect(verifier.verify).toHaveBeenCalledWith('t', 'com.example.app', nonce);
    expect(authService.resolveBusinessContext).toHaveBeenCalledWith(7);
    await expect(
      controller.native(dto, nativeReq, res as any),
    ).rejects.toMatchObject({ response: { code: 'APPLE_STATE_INVALID' } });
  });

  it('native: refuses a company account in the personal context, a form post and a forged challenge', async () => {
    accounts.resolve.mockResolvedValue({ ...user, is_company_managed: true });
    const dto = {
      identityToken: 't',
      challenge: controller.challenge().challenge,
    };
    await expect(
      controller.native(dto, nativeReq, res as any),
    ).rejects.toMatchObject({
      response: { code: 'COMPANY_ACCOUNT_PERSONAL_LOGIN' },
    });
    await expect(
      controller.native(dto, { is: () => false } as any, res as any),
    ).rejects.toThrow('JSON body required');
    await expect(
      controller.native({ ...dto, challenge: 'forged' }, nativeReq, res as any),
    ).rejects.toMatchObject({ response: { code: 'APPLE_STATE_INVALID' } });
    expect(authService.saveRefreshToken).not.toHaveBeenCalled();
  });

  it('a flow value is not a session token', () => {
    const { challenge } = controller.challenge();
    expect(() =>
      jwt.verify(challenge, { secret: env.JWT_ACCESS_SECRET }),
    ).toThrow();
  });
});
