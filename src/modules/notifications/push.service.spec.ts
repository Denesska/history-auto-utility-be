import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationDto } from './dto/notification.dto';
import { PushService } from './push.service';

const mockSend: Record<string, jest.Mock> = {
  primary: jest.fn(),
  legacy: jest.fn(),
};

jest.mock('firebase-admin/app', () => ({
  cert: jest.fn((path: string) => path),
  initializeApp: jest.fn((_options: unknown, name: string) => ({ name })),
}));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn((app: { name: string }) => ({
    sendEachForMulticast: mockSend[app.name],
  })),
}));

const ok = { success: true };
const fail = (code: string) => ({
  success: false,
  error: { code: `messaging/${code}` },
});
const reply = (...responses: object[]) => ({ responses });

describe('PushService — sending through one or two Firebase projects', () => {
  const deleteMany = jest.fn();
  let storedTokens: { token: string; platform: 'WEB' | 'ANDROID' | 'IOS' }[];

  const notification = {
    id: 1,
    type: 'CAR_SHARED',
    data: { lang: 'en' },
  } as unknown as NotificationDto;

  function createService(env: Record<string, string>): PushService {
    const prisma = {
      pushToken: {
        findMany: jest.fn(async ({ where }) =>
          storedTokens.filter(
            (t) => !where.platform || t.platform === where.platform,
          ),
        ),
        deleteMany,
      },
      userSettings: { findUnique: jest.fn(async () => ({ language: 'en' })) },
    } as unknown as PrismaService;
    const config = {
      get: (key: string) => env[key],
    } as unknown as ConfigService;
    return new PushService(prisma, config);
  }

  const primaryOnly = () =>
    createService({ FIREBASE_SERVICE_ACCOUNT_PATH: 'new.json' });
  const dual = () =>
    createService({
      FIREBASE_SERVICE_ACCOUNT_PATH: 'new.json',
      FIREBASE_LEGACY_SERVICE_ACCOUNT_PATH: 'old.json',
    });

  const sentTo = (project: 'primary' | 'legacy') =>
    mockSend[project].mock.calls.map(([message]) => message.tokens);
  const deleted = () =>
    deleteMany.mock.calls.flatMap(([query]) => query.where.token.in);

  beforeEach(() => {
    jest.clearAllMocks();
    mockSend.primary.mockReset();
    mockSend.legacy.mockReset();
    storedTokens = [{ token: 'a', platform: 'ANDROID' }];
  });

  it('does nothing without a primary service account', async () => {
    await createService({
      FIREBASE_LEGACY_SERVICE_ACCOUNT_PATH: 'old.json',
    }).sendToUser(1, notification);

    expect(mockSend.primary).not.toHaveBeenCalled();
    expect(mockSend.legacy).not.toHaveBeenCalled();
  });

  describe('only the primary project configured (unchanged behaviour)', () => {
    it('keeps a mismatched token and never uses a second project', async () => {
      mockSend.primary.mockResolvedValue(reply(fail('mismatched-credential')));

      await primaryOnly().sendToUser(1, notification);

      expect(mockSend.legacy).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
    });

    it.each([
      'registration-token-not-registered',
      'invalid-registration-token',
    ])('deletes a token that is %s', async (code) => {
      storedTokens = [
        { token: 'good', platform: 'ANDROID' },
        { token: 'bad', platform: 'ANDROID' },
      ];
      mockSend.primary.mockResolvedValue(reply(ok, fail(code)));

      await primaryOnly().sendToUser(1, notification);

      expect(deleted()).toEqual(['bad']);
    });

    it('sends web data-only and android with a notification block', async () => {
      storedTokens = [
        { token: 'w', platform: 'WEB' },
        { token: 'a', platform: 'ANDROID' },
      ];
      mockSend.primary.mockResolvedValue(reply(ok));

      await primaryOnly().sendToUser(1, notification);

      const [web, android] = mockSend.primary.mock.calls.map(
        ([message]) => message,
      );
      expect(web.tokens).toEqual(['w']);
      expect(web.notification).toBeUndefined();
      expect(web.data.title).toBeDefined();
      expect(android.tokens).toEqual(['a']);
      expect(android.notification.title).toBeDefined();
    });
  });

  describe('iOS', () => {
    beforeEach(() => {
      storedTokens = [
        { token: 'a', platform: 'ANDROID' },
        { token: 'i', platform: 'IOS' },
      ];
      mockSend.primary.mockResolvedValue(reply(ok));
    });

    it('gets the same content as android, plus a sound', async () => {
      await primaryOnly().sendToUser(1, notification);

      const [android, ios] = mockSend.primary.mock.calls.map(
        ([message]) => message,
      );
      expect(ios).toEqual({
        ...android,
        tokens: ['i'],
        apns: { payload: { aps: { sound: 'default' } } },
      });
      expect(android.apns).toBeUndefined();
    });

    it('is never retried through the legacy project, and keeps its token when Firebase has no APNs key', async () => {
      storedTokens = [{ token: 'i', platform: 'IOS' }];
      mockSend.primary.mockResolvedValue(reply(fail('third-party-auth-error')));

      await dual().sendToUser(1, notification);

      expect(mockSend.legacy).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
    });

    it.each([
      ['IOS', 'i', 'App Store'],
      ['ANDROID', 'a', 'Google Play'],
    ] as const)(
      'update reminder for %s goes only there and names its store',
      async (platform, token, store) => {
        await expect(primaryOnly().sendAppUpdate(1, platform)).resolves.toBe(
          'sent',
        );

        expect(sentTo('primary')).toEqual([[token]]);
        expect(mockSend.primary.mock.calls[0][0].notification.body).toContain(
          store,
        );
      },
    );
  });

  describe('with a legacy project', () => {
    it.each([
      'mismatched-credential',
      'sender-id-mismatch',
      'third-party-auth-error',
    ])(
      'retries only the tokens failing with %s, and keeps them when the retry works',
      async (code) => {
        storedTokens = [
          { token: 'new', platform: 'ANDROID' },
          { token: 'old', platform: 'ANDROID' },
        ];
        mockSend.primary.mockResolvedValue(reply(ok, fail(code)));
        mockSend.legacy.mockResolvedValue(reply(ok));

        await dual().sendToUser(1, notification);

        expect(sentTo('legacy')).toEqual([['old']]);
        expect(deleteMany).not.toHaveBeenCalled();
      },
    );

    it.each(['WEB', 'ANDROID'] as const)(
      'applies the same retry to %s, with the same message',
      async (platform) => {
        storedTokens = [{ token: 'old', platform }];
        mockSend.primary.mockResolvedValue(
          reply(fail('mismatched-credential')),
        );
        mockSend.legacy.mockResolvedValue(reply(ok));

        await dual().sendToUser(1, notification);

        expect(mockSend.legacy.mock.calls[0][0]).toEqual(
          mockSend.primary.mock.calls[0][0],
        );
      },
    );

    it.each([
      'registration-token-not-registered',
      'invalid-registration-token',
    ])(
      'deletes a token mismatched on primary and %s on legacy',
      async (code) => {
        mockSend.primary.mockResolvedValue(
          reply(fail('mismatched-credential')),
        );
        mockSend.legacy.mockResolvedValue(reply(fail(code)));

        await dual().sendToUser(1, notification);

        expect(deleted()).toEqual(['a']);
      },
    );

    it('deletes a token invalid on primary without a mismatch, without retrying it', async () => {
      mockSend.primary.mockResolvedValue(
        reply(fail('registration-token-not-registered')),
      );

      await dual().sendToUser(1, notification);

      expect(mockSend.legacy).not.toHaveBeenCalled();
      expect(deleted()).toEqual(['a']);
    });

    it.each(['mismatched-credential', 'internal-error'])(
      'keeps a token whose legacy retry fails with %s',
      async (code) => {
        mockSend.primary.mockResolvedValue(
          reply(fail('mismatched-credential')),
        );
        mockSend.legacy.mockResolvedValue(reply(fail(code)));

        await dual().sendToUser(1, notification);

        expect(deleteMany).not.toHaveBeenCalled();
      },
    );

    it('matches results to the right tokens in a mixed batch and logs the split without tokens', async () => {
      storedTokens = ['tok-new', 'tok-old-ok', 'tok-dead', 'tok-old-dead'].map(
        (token) => ({
          token,
          platform: 'ANDROID' as const,
        }),
      );
      mockSend.primary.mockResolvedValue(
        reply(
          ok,
          fail('mismatched-credential'),
          fail('registration-token-not-registered'),
          fail('mismatched-credential'),
        ),
      );
      mockSend.legacy.mockResolvedValue(
        reply(ok, fail('registration-token-not-registered')),
      );
      const service = dual();
      const log = jest
        .spyOn(service['logger'], 'log')
        .mockImplementation(() => undefined);

      await service.sendToUser(1, notification);

      expect(sentTo('legacy')).toEqual([['tok-old-ok', 'tok-old-dead']]);
      expect(deleted()).toEqual(['tok-dead', 'tok-old-dead']);
      const line = log.mock.calls[0][0];
      expect(line).toContain('2 ok (1 primary, 1 legacy), 2 failed');
      expect(line).not.toContain('tok-');
    });
  });
});
