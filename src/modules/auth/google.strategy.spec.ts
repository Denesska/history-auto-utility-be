import { GoogleStrategy } from './google.strategy';

// Only `validate` is under test; registering with passport needs the real module graph.
jest.mock('@nestjs/passport', () => ({ PassportStrategy: () => class {} }));

describe('GoogleStrategy with an Apple-first account', () => {
  const profile = (verified: boolean) => ({
    id: 'google-1',
    name: { givenName: 'Ana', familyName: 'Pop' },
    emails: [{ value: 'ana@example.com', verified }],
    photos: [{ value: 'p' }],
  });
  const build = () => {
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([{ id: 7 }]),
        create: jest.fn().mockResolvedValue({ id: 9 }),
        update: jest.fn().mockResolvedValue({ id: 7 }),
      },
    };
    const config = { get: () => 'x' };
    return {
      prisma,
      strategy: new GoogleStrategy(config as any, prisma as any),
    };
  };

  it('adopts it when Google verified the email', async () => {
    const { prisma, strategy } = build();
    const done = jest.fn();
    await strategy.validate('a', 'r', profile(true), done);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { google_id: 'google-1', email: 'ana@example.com' },
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith(null, { id: 7 });
  });

  it('leaves it alone for an unverified Google email', async () => {
    const { prisma, strategy } = build();
    await strategy.validate('a', 'r', profile(false), jest.fn());
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
