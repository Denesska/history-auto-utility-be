import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';

describe('AuthService sliding refresh session', () => {
  const jwt = new JwtService({});
  const DAY = 24 * 60 * 60;
  let user: { refresh_token: string | null; disabled_at: Date | null };
  let prisma: any;
  let service: AuthService;

  const tokenIssuedAgo = (seconds: number) =>
    jwt.sign(
      {
        sub: 'g1',
        ctx: { type: 'personal' },
        iat: Math.floor(Date.now() / 1000) - seconds,
      },
      { secret: process.env.JWT_REFRESH_SECRET, expiresIn: '30d' },
    );

  beforeAll(() => {
    process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
  });

  beforeEach(() => {
    user = { refresh_token: null, disabled_at: null };
    prisma = {
      user: {
        findUnique: jest.fn(async () => user),
        updateMany: jest.fn(async ({ where, data }) => {
          if (user.refresh_token !== where.refresh_token) return { count: 0 };
          user.refresh_token = data.refresh_token;
          return { count: 1 };
        }),
      },
    };
    service = new AuthService(jwt, prisma);
  });

  it('issues refresh tokens valid for 30 days', () => {
    const decoded = jwt.decode(
      service.generateRefreshToken('g1', { type: 'personal' }),
    ) as any;
    expect(decoded.exp - decoded.iat).toBe(30 * DAY);
  });

  it('keeps a token issued less than a day ago', async () => {
    const token = tokenIssuedAgo(60);
    user.refresh_token = token;
    await service.rotateRefreshTokenIfStale('g1', token, { type: 'personal' });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('re-issues a token older than a day, with the given context', async () => {
    const token = tokenIssuedAgo(2 * DAY);
    user.refresh_token = token;
    await service.rotateRefreshTokenIfStale('g1', token, {
      type: 'business',
      orgId: 4,
      orgRole: 'admin',
    } as any);
    expect(user.refresh_token).not.toBe(token);
    expect(service.getRefreshTokenContext(user.refresh_token!)).toMatchObject({
      type: 'business',
      orgId: 4,
    });
  });

  it('does not resurrect a session removed by a concurrent logout', async () => {
    const token = tokenIssuedAgo(2 * DAY);
    user.refresh_token = null;
    await service.rotateRefreshTokenIfStale('g1', token, { type: 'personal' });
    expect(user.refresh_token).toBeNull();
  });

  it('refuses disabled users', async () => {
    user.refresh_token = tokenIssuedAgo(60);
    user.disabled_at = new Date();
    await expect(service.getRefreshTokenByUserId('g1')).resolves.toBeNull();
  });
});
