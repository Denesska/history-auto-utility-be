import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CarAccessService } from './car-access.service';

describe('CarAccessService.leaveAccess', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    car: { findUnique: jest.fn() },
    carUserAccess: { findUnique: jest.fn(), delete: jest.fn() },
    notification: { deleteMany: jest.fn() },
  };
  const service = new CarAccessService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );

  beforeEach(() => jest.clearAllMocks());

  it('removes the current user access record from a shared car', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7 });
    prisma.car.findUnique.mockResolvedValue({ id: 42, user_id: 1 });
    prisma.carUserAccess.findUnique.mockResolvedValue({
      id: 99,
      car_id: 42,
      user_id: 7,
      accepted_at: new Date(),
    });
    prisma.carUserAccess.delete.mockResolvedValue({});

    await service.leaveAccess(42, 'google-user-id');

    expect(prisma.carUserAccess.delete).toHaveBeenCalledWith({
      where: { car_id_user_id: { car_id: 42, user_id: 7 } },
    });
    expect(prisma.notification.deleteMany).not.toHaveBeenCalled();
  });

  it('drops the invite notification when a pending invitation is refused', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7 });
    prisma.car.findUnique.mockResolvedValue({ id: 42, user_id: 1 });
    prisma.carUserAccess.findUnique.mockResolvedValue({ accepted_at: null });
    prisma.carUserAccess.delete.mockResolvedValue({});

    await service.leaveAccess(42, 'google-user-id');

    expect(prisma.carUserAccess.delete).toHaveBeenCalledWith({
      where: { car_id_user_id: { car_id: 42, user_id: 7 } },
    });
    expect(prisma.notification.deleteMany).toHaveBeenCalledWith({
      where: {
        user_id: 7,
        type: 'CAR_SHARED',
        data: { path: ['carId'], equals: 42 },
      },
    });
  });

  it('does not allow the owner to leave their own car', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7 });
    prisma.car.findUnique.mockResolvedValue({ id: 42, user_id: 7 });

    await expect(
      service.leaveAccess(42, 'google-user-id'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.carUserAccess.delete).not.toHaveBeenCalled();
  });

  it('returns not found when the user has no access record', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7 });
    prisma.car.findUnique.mockResolvedValue({ id: 42, user_id: 1 });
    prisma.carUserAccess.findUnique.mockResolvedValue(null);

    await expect(
      service.leaveAccess(42, 'google-user-id'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.carUserAccess.delete).not.toHaveBeenCalled();
  });
});

describe('CarAccessService.getPendingInvitation', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    carUserAccess: { findUnique: jest.fn() },
  };
  const storage = { createPresignedGetUrl: jest.fn() };
  const service = new CarAccessService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    storage as any,
  );

  const pending = {
    role: 'USER',
    accepted_at: null,
    car: {
      id: 42,
      make: 'Dacia',
      model: 'Logan',
      variant: null,
      year: 2020,
      license_plate: 'B 01 ABC',
      organization_id: null,
      photos: [
        { url: 'cars/other.jpg', is_default: false },
        { url: 'cars/default.jpg', is_default: true },
      ],
    },
    invited_by: { first_name: 'Ana', last_name: 'Pop' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({ id: 7 });
    storage.createPresignedGetUrl.mockResolvedValue('https://signed');
  });

  it('returns the preview of the caller own pending invitation', async () => {
    prisma.carUserAccess.findUnique.mockResolvedValue(pending);

    await expect(
      service.getPendingInvitation(42, 'google-user-id'),
    ).resolves.toEqual({
      car_id: 42,
      make: 'Dacia',
      model: 'Logan',
      variant: null,
      year: 2020,
      license_plate: 'B 01 ABC',
      role: 'USER',
      invited_by_name: 'Ana Pop',
      photo_url: 'https://signed',
    });
    expect(storage.createPresignedGetUrl).toHaveBeenCalledWith(
      'cars/default.jpg',
    );
  });

  it('returns not found when there is no access row', async () => {
    prisma.carUserAccess.findUnique.mockResolvedValue(null);

    await expect(
      service.getPendingInvitation(42, 'google-user-id'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns not found for an accepted invitation', async () => {
    prisma.carUserAccess.findUnique.mockResolvedValue({
      ...pending,
      accepted_at: new Date(),
    });

    await expect(
      service.getPendingInvitation(42, 'google-user-id'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("does not show another user's invitation", async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 8 });
    prisma.carUserAccess.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(where.car_id_user_id.user_id === 7 ? pending : null),
    );

    await expect(
      service.getPendingInvitation(42, 'other-google-id'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
