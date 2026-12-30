import { TripAccessService } from './trip-access.service';
import { TripService } from './trip.service';

const OWNER = 1; // owns the car
const CREATOR = 2; // created the trip, has car access
const DRIVER = 3; // another user with car access
const SHARED = 4; // trip share only
const CAR = 100;
const TRIP = 10;

function build() {
  const carUsers = new Set([OWNER, CREATOR, DRIVER]);
  const shares = new Set([SHARED]);
  const trip = {
    id: TRIP,
    car_id: CAR,
    user_id: CREATOR,
    currency: 'RON',
    start_date: new Date('2026-12-01'),
    end_date: null,
    finished_at: null,
  };
  const expense = {
    id: 20,
    trip_id: TRIP,
    user_id: CREATOR,
    maintenance_record_id: null as number | null,
    document_id: null,
  };
  const moment = {
    id: 30,
    trip_id: TRIP,
    user_id: CREATOR,
    text: 'Apus',
    rating: null,
  };
  const prisma = {
    car: { findUnique: jest.fn(async () => ({ user_id: OWNER })) },
    trip: {
      findUnique: jest.fn(async () => trip),
      delete: jest.fn(async () => trip),
    },
    tripUserAccess: {
      findUnique: jest.fn(async ({ where }: any) =>
        shares.has(where.trip_id_user_id.user_id)
          ? { accepted_at: new Date() }
          : null,
      ),
      deleteMany: jest.fn(async ({ where }: any) => ({
        count: shares.delete(where.user_id) ? 1 : 0,
      })),
    },
    tripHidden: { upsert: jest.fn(), deleteMany: jest.fn() },
    tripExpense: {
      findUnique: jest.fn(async () => expense),
      findMany: jest.fn(async () => []),
      delete: jest.fn(async () => expense),
    },
    tripMoment: {
      findUnique: jest.fn(async () => moment),
      findMany: jest.fn(async () => []),
      delete: jest.fn(async () => moment),
      update: jest.fn(async () => moment),
    },
  };
  const carAccess = {
    assertHasAccess: jest.fn(async (_car: number, userId: number) => {
      if (!carUsers.has(userId)) throw new Error('no access');
    }),
  };
  const unused = {} as any;
  const access = new TripAccessService(
    prisma as any,
    carAccess as any,
    unused,
    unused,
    unused,
  );
  const service = new TripService(
    prisma as any,
    carAccess as any,
    unused,
    { removeFor: jest.fn() } as any,
    unused,
    unused,
    unused,
    { remove: jest.fn() } as any,
    access,
    unused,
  );
  return { service, access, prisma, carUsers, expense };
}

const code = (value: string) =>
  expect.objectContaining({
    response: expect.objectContaining({ code: value }),
  });

describe('deleting a trip for everyone', () => {
  it('is for its creator', async () => {
    const { service, prisma } = build();
    await service.deleteTrip(TRIP, CREATOR);
    expect(prisma.trip.delete).toHaveBeenCalled();
  });

  it.each([
    ['another user of the car', DRIVER],
    ['the car owner while the creator can still use the car', OWNER],
  ])('is refused to %s', async (_label, userId) => {
    const { service, prisma } = build();
    await expect(service.deleteTrip(TRIP, userId)).rejects.toEqual(
      code('TRIP_DELETE_NOT_CREATOR'),
    );
    expect(prisma.trip.delete).not.toHaveBeenCalled();
  });

  it('is refused to a shared-only user', async () => {
    const { service, prisma } = build();
    await expect(service.deleteTrip(TRIP, SHARED)).rejects.toEqual(
      code('TRIP_NO_CAR_ACCESS'),
    );
    expect(prisma.trip.delete).not.toHaveBeenCalled();
  });

  it('passes to the car owner once the creator has lost the car', async () => {
    const { service, carUsers, prisma } = build();
    carUsers.delete(CREATOR);
    await expect(service.deleteTrip(TRIP, DRIVER)).rejects.toEqual(
      code('TRIP_DELETE_NOT_CREATOR'),
    );
    await service.deleteTrip(TRIP, OWNER);
    expect(prisma.trip.delete).toHaveBeenCalled();
  });
});

describe('removing a trip for me', () => {
  it('hides it for a user of the car and can bring it back', async () => {
    const { access, prisma } = build();
    expect(await access.hide(TRIP, DRIVER)).toEqual({
      hidden: true,
      left_share: false,
    });
    expect(prisma.tripHidden.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { trip_id: TRIP, user_id: DRIVER } }),
    );
    expect(prisma.trip.delete).not.toHaveBeenCalled();
    await access.unhide(TRIP, DRIVER);
    expect(prisma.tripHidden.deleteMany).toHaveBeenCalledWith({
      where: { trip_id: TRIP, user_id: DRIVER },
    });
  });

  it('leaves the share of a shared-only user, with nothing to hide', async () => {
    const { access, prisma } = build();
    expect(await access.hide(TRIP, SHARED)).toEqual({
      hidden: false,
      left_share: true,
    });
    expect(prisma.tripHidden.upsert).not.toHaveBeenCalled();
  });

  it('does both for a user with a share and the car', async () => {
    const { access, carUsers } = build();
    carUsers.add(SHARED);
    expect(await access.hide(TRIP, SHARED)).toEqual({
      hidden: true,
      left_share: true,
    });
  });

  it('is not for the one who can delete it', async () => {
    const { access, prisma } = build();
    await expect(access.hide(TRIP, CREATOR)).rejects.toEqual(
      code('TRIP_HIDE_OWN'),
    );
    expect(prisma.tripHidden.upsert).not.toHaveBeenCalled();
  });
});

describe('rights on expenses and memories', () => {
  // The creator is the trip manager; DRIVER and SHARED are participants. Entries are written by `author`.
  const authored = (author: number) => {
    const built = build();
    built.expense.user_id = author;
    built.prisma.tripMoment.findUnique.mockResolvedValue({
      id: 30,
      trip_id: TRIP,
      user_id: author,
      text: 'Apus',
      rating: null,
    });
    built.prisma.tripMoment.update.mockResolvedValue({
      id: 30,
      trip_id: TRIP,
      user_id: author,
      text: 'x',
      rating: null,
    });
    return built;
  };

  it.each([
    ['the author', DRIVER],
    ['the trip manager', CREATOR],
  ])('lets %s delete an expense and a memory', async (_label, userId) => {
    const { service, prisma } = authored(DRIVER);
    await service.deleteExpense(20, userId);
    await service.deleteMoment(30, userId);
    expect(prisma.tripExpense.delete).toHaveBeenCalled();
    expect(prisma.tripMoment.delete).toHaveBeenCalled();
  });

  it.each([
    ['a shared participant', SHARED],
    ['the car owner who is not the manager', OWNER],
  ])('refuses %s', async (_label, userId) => {
    const { service, prisma } = authored(DRIVER);
    await expect(service.deleteExpense(20, userId)).rejects.toEqual(
      code('TRIP_EXPENSE_DELETE_FORBIDDEN'),
    );
    await expect(service.deleteMoment(30, userId)).rejects.toEqual(
      code('TRIP_MOMENT_DELETE_FORBIDDEN'),
    );
    await expect(
      service.updateMoment(30, { text: 'x' }, userId),
    ).rejects.toEqual(code('TRIP_MOMENT_EDIT_FORBIDDEN'));
    expect(prisma.tripExpense.delete).not.toHaveBeenCalled();
    expect(prisma.tripMoment.delete).not.toHaveBeenCalled();
    expect(prisma.tripMoment.update).not.toHaveBeenCalled();
  });

  it('keeps editing a memory for its author, not even the manager', async () => {
    const { service } = authored(DRIVER);
    await expect(
      service.updateMoment(30, { text: 'x' }, CREATOR),
    ).rejects.toEqual(code('TRIP_MOMENT_EDIT_FORBIDDEN'));
    await expect(
      service.updateMoment(30, { text: 'x' }, DRIVER),
    ).resolves.toMatchObject({ can_edit: true, can_delete: true });
  });

  it('keeps the car-access lock on top of authorship', async () => {
    const { service, expense } = authored(SHARED);
    expense.maintenance_record_id = 5;
    await expect(service.deleteExpense(20, SHARED)).rejects.toThrow();
  });
});
