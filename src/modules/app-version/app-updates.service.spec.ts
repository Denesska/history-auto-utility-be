import { PrismaService } from '../../prisma/prisma.service';
import { PushService } from '../notifications/push.service';
import { AppUpdatesService, REMIND_COOLDOWN_MS } from './app-updates.service';

interface Row {
  user_id: number;
  platform: string;
  app_version: string;
  app_build: number | null;
  last_seen_at: Date;
  remind_requested_at: Date | null;
}

const installation = (
  user_id: number,
  app_version: string,
  over: Partial<Row> = {},
): Row => ({
  user_id,
  platform: 'android',
  app_version,
  app_build: null,
  last_seen_at: new Date(),
  remind_requested_at: null,
  ...over,
});

const release = {
  platform: 'android',
  latest_version: '0.7.0',
  latest_build: null,
  min_version: null as string | null,
  min_build: null,
};

function setup(rows: Row[], releases = [release]) {
  const prisma = {
    appRelease: {
      findUnique: jest.fn(
        async ({ where }) =>
          releases.find((r) => r.platform === where.platform) ?? null,
      ),
      findMany: jest.fn(async () => releases),
      upsert: jest.fn(async ({ create }) => create),
    },
    appInstallation: {
      upsert: jest.fn(async ({ where, create, update }) => {
        const key = where.user_id_platform;
        let row = rows.find(
          (r) => r.user_id === key.user_id && r.platform === key.platform,
        );
        if (row) Object.assign(row, update);
        else rows.push((row = { remind_requested_at: null, ...create }));
        return row;
      }),
      findMany: jest.fn(async ({ where }) =>
        rows
          .filter(
            (r) => where.user_id === undefined || r.user_id === where.user_id,
          )
          .map((r) => ({
            ...r,
            user: {
              first_name: 'A',
              last_name: 'B',
              email: 'x@example.test',
              push_tokens: [{ platform: 'ANDROID' }],
            },
          })),
      ),
      updateMany: jest.fn(async ({ where, data }) => {
        const row = rows.find(
          (r) => r.user_id === where.user_id && r.platform === where.platform,
        )!;
        const cutoff: Date = where.OR[1].remind_requested_at.lt;
        if (row.remind_requested_at && row.remind_requested_at >= cutoff)
          return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  };
  const push = { sendAppUpdate: jest.fn(async () => 'sent' as const) };
  const service = new AppUpdatesService(
    prisma as unknown as PrismaService,
    push as unknown as PushService,
  );
  return { service, prisma, push, rows };
}

describe('AppUpdatesService', () => {
  describe('check', () => {
    it('records a signed-in user and answers available', async () => {
      const { service, rows } = setup([]);

      const result = await service.check(
        { platform: 'android', version: '0.6.4', build: 5, store: 'none' },
        1,
      );

      expect(result).toEqual({
        status: 'available',
        latestVersion: '0.7.0',
        latestBuild: null,
        remindAt: null,
      });
      expect(rows).toEqual([
        expect.objectContaining({
          user_id: 1,
          app_version: '0.6.4',
          app_build: 5,
        }),
      ]);
    });

    it('answers signed-out apps without recording anything', async () => {
      const { service, prisma } = setup([]);

      await expect(
        service.check({ platform: 'android', version: '0.6.4' }),
      ).resolves.toMatchObject({ status: 'available' });

      expect(prisma.appInstallation.upsert).not.toHaveBeenCalled();
    });

    it('passes on the last reminder only while the app is outdated', async () => {
      const at = new Date('2026-12-29T10:00:00Z');
      const { service } = setup([
        installation(1, '0.6.4', { remind_requested_at: at }),
      ]);

      await expect(
        service.check({ platform: 'android', version: '0.6.4' }, 1),
      ).resolves.toMatchObject({ remindAt: at.toISOString() });
      await expect(
        service.check({ platform: 'android', version: '0.7.0' }, 1),
      ).resolves.toMatchObject({
        status: 'up-to-date',
        remindAt: null,
      });
    });

    it('still answers when the version cannot be recorded', async () => {
      const { service, prisma } = setup([]);
      prisma.appInstallation.upsert.mockRejectedValueOnce(new Error('db'));

      await expect(
        service.check({ platform: 'android', version: '0.6.4' }, 1),
      ).resolves.toMatchObject({ status: 'available' });
    });
  });

  describe('outdated list', () => {
    it('lists only installations older than the published release, flagging required ones', async () => {
      const { service } = setup(
        [
          installation(1, '0.7.0'),
          installation(2, '0.6.4'),
          installation(3, '0.5.0'),
          installation(4, '0.1.0', { platform: 'ios' }),
        ],
        [{ ...release, min_version: '0.6.0' }],
      );

      const list = await service.outdated();

      expect(list.map((r) => [r.userId, r.required])).toEqual([
        [2, false],
        [3, true],
      ]);
    });

    it('says whether the user has a push token for the outdated platform', async () => {
      const { service } = setup(
        [
          installation(1, '0.6.4'),
          installation(2, '0.6.4', { platform: 'ios' }),
        ],
        [release, { ...release, platform: 'ios' }],
      );

      const list = await service.outdated();

      expect(list.map((r) => [r.platform, r.hasPush])).toEqual([
        ['android', true],
        ['ios', false],
      ]);
    });

    it('is empty while no release is configured', async () => {
      const { service } = setup([installation(1, '0.1.0')], []);
      await expect(service.outdated()).resolves.toEqual([]);
    });
  });

  describe('remind', () => {
    it('reminds every outdated user once, never up-to-date ones', async () => {
      const { service, push, rows } = setup([
        installation(1, '0.7.0'),
        installation(2, '0.6.4'),
        installation(3, '0.5.0'),
      ]);

      await expect(service.remind({ all: true })).resolves.toEqual({
        reminded: 2,
        pushed: 2,
        skippedRecent: 0,
      });
      await expect(service.remind({ all: true })).resolves.toEqual({
        reminded: 0,
        pushed: 0,
        skippedRecent: 2,
      });

      expect(push.sendAppUpdate.mock.calls).toEqual([
        [2, 'ANDROID'],
        [3, 'ANDROID'],
      ]);
      expect(rows[0].remind_requested_at).toBeNull();
    });

    it('pushes to each outdated platform of a user, counting the user once', async () => {
      const { service, push } = setup(
        [
          installation(2, '0.6.4'),
          installation(2, '0.6.4', { platform: 'ios' }),
        ],
        [release, { ...release, platform: 'ios' }],
      );

      await expect(service.remind({ userId: 2 })).resolves.toEqual({
        reminded: 1,
        pushed: 1,
        skippedRecent: 0,
      });
      expect(push.sendAppUpdate.mock.calls).toEqual([
        [2, 'ANDROID'],
        [2, 'IOS'],
      ]);
    });

    it('sends nothing to a single up-to-date user', async () => {
      const { service, push } = setup([installation(1, '0.7.0')]);

      await expect(service.remind({ userId: 1 })).resolves.toEqual({
        reminded: 0,
        pushed: 0,
        skippedRecent: 0,
      });
      expect(push.sendAppUpdate).not.toHaveBeenCalled();
    });

    it('does not send twice when called concurrently', async () => {
      const { service, push } = setup([installation(2, '0.6.4')]);

      await Promise.all([
        service.remind({ userId: 2 }),
        service.remind({ userId: 2 }),
      ]);

      expect(push.sendAppUpdate).toHaveBeenCalledTimes(1);
    });

    it('allows another reminder after the cooldown', async () => {
      const old = new Date(Date.now() - REMIND_COOLDOWN_MS - 1000);
      const { service, push } = setup([
        installation(2, '0.6.4', { remind_requested_at: old }),
      ]);

      await service.remind({ userId: 2 });
      expect(push.sendAppUpdate).toHaveBeenCalledTimes(1);
    });

    it('requires an explicit target', async () => {
      const { service } = setup([installation(2, '0.6.4')]);
      await expect(service.remind({})).rejects.toThrow('userId or all');
    });

    it('keeps the screen reminder when the push fails', async () => {
      const { service, push, rows } = setup([installation(2, '0.6.4')]);
      push.sendAppUpdate.mockRejectedValueOnce(new Error('fcm down'));

      await expect(service.remind({ userId: 2 })).resolves.toEqual({
        reminded: 1,
        pushed: 0,
        skippedRecent: 0,
      });
      expect(rows[0].remind_requested_at).not.toBeNull();
    });
  });

  describe('release config', () => {
    it.each([
      [{ latestVersion: '0.7.0', minVersion: '0.8.0' }],
      [{ latestVersion: '0.7.0', latestBuild: 5, minBuild: 6 }],
      [{ latestVersion: '0.7.0', minBuild: 6 }],
    ])('refuses a minimum above the latest (%o)', async (dto) => {
      const { service, prisma } = setup([]);
      await expect(service.saveRelease('android', dto)).rejects.toThrow(
        'minimum version',
      );
      expect(prisma.appRelease.upsert).not.toHaveBeenCalled();
    });

    it('rejects an unknown platform', async () => {
      const { service } = setup([]);
      await expect(
        service.saveRelease('web', { latestVersion: '1.0.0' }),
      ).rejects.toThrow('Unknown platform');
    });
  });
});
