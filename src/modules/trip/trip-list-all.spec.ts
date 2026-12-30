import { TripAccessService } from './trip-access.service';
import { TripService } from './trip.service';

type CarRow = {
  id: number;
  organization_id: number | null;
  status: 'ACTIVE' | 'SOLD';
  make: string;
  model: string;
  nickname?: string;
};
type TripRow = {
  id: number;
  car_id: number;
  start_date: Date;
  hidden_by?: { user_id: number }[];
  sharedWith?: { user_id: number; accepted_at: Date | null }[];
};

const USER = 7;

/** Evaluates the subset of Prisma `where` that listAll uses. */
function matches(row: any, where: any): boolean {
  return Object.entries<any>(where).every(([key, cond]) => {
    if (key === 'OR') return cond.some((w: any) => matches(row, w));
    const value = row[key];
    if (cond === null || typeof cond !== 'object') return value === cond;
    if ('in' in cond) return cond.in.includes(value);
    if ('not' in cond) return value !== cond.not;
    if ('some' in cond) return value.some((v: any) => matches(v, cond.some));
    if ('none' in cond) return !value.some((v: any) => matches(v, cond.none));
    return matches(value, cond);
  });
}

function build(cars: CarRow[], trips: TripRow[], accessibleCarIds: number[]) {
  const findMany = jest.fn(async ({ where }: any) =>
    trips
      .map((t) => ({
        ...t,
        car: cars.find((c) => c.id === t.car_id)!,
        shared_users: t.sharedWith ?? [],
        hidden_by: t.hidden_by ?? [],
      }))
      .filter((t) => matches(t, where))
      .sort(
        (a, b) =>
          b.start_date.getTime() - a.start_date.getTime() || b.id - a.id,
      )
      .map(
        ({ car, shared_users: _s, sharedWith: _w, hidden_by: _h, ...t }) => ({
          ...t,
          expenses: [],
          _count: { moments: 0 },
          car: {
            make: car.make,
            model: car.model,
            user_nicknames: car.nickname ? [{ nickname: car.nickname }] : [],
          },
        }),
      ),
  );
  const carAccess = {
    getAccessibleCarIds: jest.fn().mockResolvedValue(accessibleCarIds),
  };
  const unused = {} as any;
  const prisma = {
    trip: { findMany },
    car: { findUnique: jest.fn().mockResolvedValue(null) },
  } as any;
  const access = new TripAccessService(
    prisma,
    { assertHasAccess: jest.fn().mockResolvedValue(undefined) } as any,
    unused,
    unused,
    unused,
  );
  const service = new TripService(
    prisma,
    carAccess as any,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    access,
    unused,
  );
  return { service, findMany };
}

describe('TripService.listAll', () => {
  const car = (id: number, extra: Partial<CarRow> = {}): CarRow => ({
    id,
    organization_id: null,
    status: 'ACTIVE',
    make: 'Dacia',
    model: 'Logan',
    ...extra,
  });
  const trip = (
    id: number,
    car_id: number,
    day: number,
    extra: Partial<TripRow> = {},
  ): TripRow => ({
    id,
    car_id,
    start_date: new Date(Date.UTC(2026, 0, day)),
    ...extra,
  });
  const shared = (accepted: boolean) => [
    { user_id: USER, accepted_at: accepted ? new Date() : null },
  ];

  it('lists trips of accessible cars newest first, with label, access flag and summary', async () => {
    const { service } = build(
      [car(1, { nickname: 'Albastra' }), car(2)],
      [trip(10, 1, 1), trip(11, 2, 5), trip(12, 2, 5)],
      [1, 2],
    );

    const result = await service.listAll(USER);

    expect(result.map((t) => t.id)).toEqual([12, 11, 10]);
    expect(result.map((t) => t.car_label)).toEqual([
      'Dacia Logan',
      'Dacia Logan',
      'Albastra',
    ]);
    expect(result.every((t) => t.car_access)).toBe(true);
    expect(result[0].summary).toMatchObject({
      total: 0,
      expense_count: 0,
      moment_count: 0,
    });
  });

  it('includes accepted shared trips without car access and excludes pending ones', async () => {
    const { service } = build(
      [car(1)],
      [
        trip(20, 1, 1, { sharedWith: shared(true) }),
        trip(21, 1, 2, { sharedWith: shared(false) }),
      ],
      [],
    );

    const result = await service.listAll(USER);

    expect(result.map((t) => [t.id, t.car_access])).toEqual([[20, false]]);
  });

  it('lists a trip that is both on an accessible car and shared only once', async () => {
    const { service, findMany } = build(
      [car(1)],
      [trip(30, 1, 1, { sharedWith: shared(true) })],
      [1],
    );

    const result = await service.listAll(USER);

    expect(result.map((t) => [t.id, t.car_access])).toEqual([[30, true]]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('leaves out trips the user removed, and only for them', async () => {
    const { service } = build(
      [car(1)],
      [
        trip(50, 1, 1, { hidden_by: [{ user_id: USER }] }),
        trip(51, 1, 2, { hidden_by: [{ user_id: USER + 1 }] }),
      ],
      [1],
    );

    expect((await service.listAll(USER)).map((t) => t.id)).toEqual([51]);
  });

  it('excludes trips of organization and SOLD cars', async () => {
    const cars = [
      car(1),
      car(2, { organization_id: 3 }),
      car(3, { status: 'SOLD' }),
    ];
    const { service } = build(
      cars,
      [trip(40, 1, 1), trip(41, 2, 2), trip(42, 3, 3)],
      [1, 2, 3],
    );

    expect((await service.listAll(USER)).map((t) => t.id)).toEqual([40]);
  });
});
