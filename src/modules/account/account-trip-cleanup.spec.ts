import {
  applyAccountTripCleanup,
  planAccountTripCleanup,
} from './account-trip-cleanup';

type Row = { id: number; trip_id: number; user_id: number };
type TripRow = {
  id: number;
  car_id: number;
  user_id: number;
  notes: string | null;
};
type Access = { id: number; trip_id: number; user_id: number };

/** In-memory stand-in for the few Prisma calls the helper makes (where: id/in, user_id, trip_id, car_id in/notIn, trip.car_id). */
function fakeDb(state: {
  trips: TripRow[];
  expenses: Row[];
  moments: Row[];
  access: Access[];
}) {
  const carOf = (tripId: number) =>
    state.trips.find((t) => t.id === tripId)?.car_id;
  const matchIn = (v: number, f: any) =>
    f?.in
      ? f.in.includes(v)
      : f?.notIn
        ? !f.notIn.includes(v)
        : f === undefined || f === v;
  const rowMatch = (r: Row, w: any) =>
    (w.id === undefined || matchIn(r.id, w.id)) &&
    (w.user_id === undefined || r.user_id === w.user_id) &&
    (w.trip_id === undefined || r.trip_id === w.trip_id) &&
    (w.trip?.car_id === undefined || matchIn(carOf(r.trip_id)!, w.trip.car_id));
  const table = (key: 'expenses' | 'moments') => ({
    findMany: jest.fn(async ({ where }: any) =>
      state[key].filter((r) => rowMatch(r, where)).map((r) => ({ id: r.id })),
    ),
    count: jest.fn(
      async ({ where }: any) =>
        state[key].filter((r) => rowMatch(r, where)).length,
    ),
    deleteMany: jest.fn(async ({ where }: any) => {
      const before = state[key].length;
      state[key] = state[key].filter((r) => !rowMatch(r, where));
      return { count: before - state[key].length };
    }),
  });
  return {
    tripExpense: table('expenses'),
    tripMoment: table('moments'),
    trip: {
      findMany: jest.fn(async ({ where }: any) =>
        state.trips
          .filter(
            (t) =>
              t.user_id === where.user_id && matchIn(t.car_id, where.car_id),
          )
          .map((t) => ({ id: t.id })),
      ),
      delete: jest.fn(async ({ where }: any) => {
        state.trips = state.trips.filter((t) => t.id !== where.id);
        state.access = state.access.filter((a) => a.trip_id !== where.id);
      }),
      update: jest.fn(async ({ where, data }: any) =>
        Object.assign(
          state.trips.find((t) => t.id === where.id)!,
          data,
        ),
      ),
    },
    tripUserAccess: {
      deleteMany: jest.fn(async ({ where }: any) => {
        state.access = state.access.filter((a) => a.user_id !== where.user_id);
      }),
    },
  };
}

describe('account trip cleanup', () => {
  const ME = 1;
  const OTHER = 2;
  // Car 10 = my personal car (deleted with the account); car 20 = someone else's car.
  const seed = () => ({
    trips: [
      { id: 100, car_id: 10, user_id: ME, notes: 'mine' }, // cascades with my car
      { id: 200, car_id: 20, user_id: OTHER, notes: 'theirs' }, // their trip, I added things
      { id: 300, car_id: 20, user_id: ME, notes: 'only me' }, // my trip on their car, nobody else added anything
      { id: 400, car_id: 20, user_id: ME, notes: 'shared' }, // my trip on their car, they added an expense
    ],
    expenses: [
      { id: 1, trip_id: 100, user_id: OTHER }, // other participant's receipt in my trip
      { id: 2, trip_id: 200, user_id: ME },
      { id: 3, trip_id: 200, user_id: OTHER },
      { id: 4, trip_id: 300, user_id: ME },
      { id: 5, trip_id: 400, user_id: OTHER },
      { id: 6, trip_id: 400, user_id: ME },
    ],
    moments: [
      { id: 11, trip_id: 100, user_id: ME },
      { id: 12, trip_id: 200, user_id: ME },
      { id: 13, trip_id: 200, user_id: OTHER },
    ],
    access: [
      { id: 1, trip_id: 200, user_id: ME },
      { id: 2, trip_id: 400, user_id: OTHER },
    ],
  });

  it('plans attachment purges for trips on deleted cars (any author) and finds my entries elsewhere', async () => {
    const plan = await planAccountTripCleanup(fakeDb(seed()) as any, ME, [10]);
    expect(plan).toEqual({
      cascadedExpenseIds: [1],
      cascadedMomentIds: [11],
      foreignExpenseIds: [2, 4, 6],
      foreignMomentIds: [12],
      foreignTripIds: [300, 400],
    });
  });

  it("deletes my entries in other trips, my trips nobody else used, my share rows; keeps others' data", async () => {
    const state = seed();
    const db = fakeDb(state);
    const plan = await planAccountTripCleanup(db as any, ME, [10]);
    const deleted = await applyAccountTripCleanup(db as any, ME, plan);

    expect(deleted).toEqual([300]);
    expect(state.expenses.map((e) => e.id).sort()).toEqual([1, 3, 5]); // 1 goes later with my car (cascade)
    expect(state.moments.map((m) => m.id).sort()).toEqual([11, 13]);
    expect(state.trips.map((t) => t.id).sort()).toEqual([100, 200, 400]);
    expect(state.trips.find((t) => t.id === 400)!.notes).toBeNull();
    expect(state.trips.find((t) => t.id === 200)!.notes).toBe('theirs');
    expect(state.access).toEqual([{ id: 2, trip_id: 400, user_id: OTHER }]);
  });

  it('works for a user without personal cars', async () => {
    const plan = await planAccountTripCleanup(fakeDb(seed()) as any, ME, []);
    expect(plan.cascadedExpenseIds).toEqual([]);
    expect(plan.foreignTripIds).toEqual([100, 300, 400]);
  });
});
