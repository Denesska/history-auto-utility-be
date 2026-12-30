import { PrismaService } from '../../prisma/prisma.service';
import { ActivityService } from './activity.service';

function setup() {
  const prisma = {
    appInstallation: { upsert: jest.fn() },
    userActivityDay: { upsert: jest.fn() },
    user: { updateMany: jest.fn() },
    $transaction: jest.fn(),
  };
  return {
    prisma,
    service: new ActivityService(prisma as unknown as PrismaService),
  };
}

describe('ActivityService — installed app versions', () => {
  it('records native platforms only, keeping the build of the same version', async () => {
    const { prisma, service } = setup();
    service.record(1, 'android', '0.7.0', 9);
    service.record(1, 'android', '0.7.0', null);
    service.record(2, 'web', '0.7.0', null);

    await service.flush();

    expect(prisma.appInstallation.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.appInstallation.upsert.mock.calls[0][0].update).toMatchObject(
      { app_version: '0.7.0', app_build: 9 },
    );
  });

  it('still counts the activity when the version cannot be saved', async () => {
    const { prisma, service } = setup();
    prisma.appInstallation.upsert.mockRejectedValue(
      new Error('relation does not exist'),
    );
    service.record(1, 'android', '0.7.0', 9);

    await service.flush();

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
