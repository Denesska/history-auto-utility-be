import { AppleAccountService } from './apple-account.service';

describe('AppleAccountService (linking rule)', () => {
  const identity = {
    sub: 'apple-sub-1',
    email: 'ana@example.com',
    emailVerified: true,
  };
  const account = (over: object = {}) => ({
    id: 7,
    google_id: 'g-7',
    apple_sub: null,
    disabled_at: null,
    is_company_managed: false,
    ...over,
  });
  let prisma: {
    user: Record<'findUnique' | 'findMany' | 'create' | 'update', jest.Mock>;
  };
  let service: AppleAccountService;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }) => ({ id: 1, ...data })),
        update: jest.fn(async ({ data }) => ({ ...account(), ...data })),
      },
    };
    service = new AppleAccountService(prisma as any);
  });

  const code = (c: string) => ({ response: { code: c } });

  it('returns a known sub as is, even without an email', async () => {
    prisma.user.findUnique.mockResolvedValue(
      account({ apple_sub: 'apple-sub-1' }),
    );
    await expect(
      service.resolve({
        sub: 'apple-sub-1',
        email: null,
        emailVerified: false,
      }),
    ).resolves.toMatchObject({ id: 7 });
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('rejects a disabled account', async () => {
    prisma.user.findUnique.mockResolvedValue(
      account({ disabled_at: new Date() }),
    );
    await expect(service.resolve(identity)).rejects.toMatchObject(
      code('ACCOUNT_DISABLED'),
    );
  });

  it('links by verified email, case-insensitively', async () => {
    prisma.user.findMany.mockResolvedValue([account()]);
    await service.resolve(identity);
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({
      email: { equals: 'ana@example.com', mode: 'insensitive' },
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { apple_sub: 'apple-sub-1' },
    });
  });

  it('never lets an unverified email reach an existing account', async () => {
    prisma.user.findMany.mockResolvedValue([account()]);
    await expect(
      service.resolve({ ...identity, emailVerified: false }),
    ).rejects.toMatchObject(code('APPLE_EMAIL_UNVERIFIED'));
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      'company-managed',
      [account({ is_company_managed: true })],
      'COMPANY_ACCOUNT_PERSONAL_LOGIN',
    ],
    ['disabled', [account({ disabled_at: new Date() })], 'ACCOUNT_DISABLED'],
    [
      'already linked to another Apple ID',
      [account({ apple_sub: 'other' })],
      'APPLE_ACCOUNT_CONFLICT',
    ],
    [
      'ambiguous (two emails differing in case)',
      [account(), account({ id: 8 })],
      'APPLE_ACCOUNT_CONFLICT',
    ],
  ])('does not link a %s account', async (_name, matches, expected) => {
    prisma.user.findMany.mockResolvedValue(matches);
    await expect(service.resolve(identity)).rejects.toMatchObject(
      code(expected as string),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses a new account without an email', async () => {
    await expect(
      service.resolve({ ...identity, email: null }),
    ).rejects.toMatchObject(code('APPLE_EMAIL_REQUIRED'));
  });

  it('creates an account with the name of the first authorization', async () => {
    await service.resolve(identity, { firstName: ' Ana ', lastName: 'Pop' });
    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
      apple_sub: 'apple-sub-1',
      email: 'ana@example.com',
      first_name: 'Ana',
      last_name: 'Pop',
      picture: '',
      google_id: expect.stringMatching(/^apple:/),
    });
  });

  it('falls back to the email name, but not to a relay address', async () => {
    await service.resolve(identity);
    await service.resolve({
      ...identity,
      email: 'x1y2@privaterelay.appleid.com',
    });
    expect(
      prisma.user.create.mock.calls.map((c) => c[0].data.first_name),
    ).toEqual(['ana', '']);
  });
});
