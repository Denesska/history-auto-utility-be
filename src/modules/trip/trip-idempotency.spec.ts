import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateTripExpenseDto } from './dto/create-trip-expense.dto';
import { CreateTripMomentDto } from './dto/create-trip-moment.dto';
import { UpdateTripExpenseDto } from './dto/update-trip-expense.dto';
import { UpdateTripMomentDto } from './dto/update-trip-moment.dto';
import { TripService } from './trip.service';

const USER = 7;
const OTHER_USER = 8;
const KEY = '3f2b8c1a-9d4e-4f6a-8b2c-1a2b3c4d5e6f';
const trip = {
  id: 1,
  car_id: 2,
  currency: 'RON',
  start_date: new Date('2026-12-01'),
  end_date: null,
  finished_at: null,
};

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });

/** In-memory table with the `[user_id, client_id]` unique constraint. */
function table() {
  const rows: any[] = [];
  const byKey = (k: any) =>
    rows.find((r) => r.user_id === k.user_id && r.client_id === k.client_id) ??
    null;
  return {
    rows,
    findUnique: jest.fn(async ({ where }: any) =>
      where.user_id_client_id
        ? byKey(where.user_id_client_id)
        : (rows.find((r) => r.id === where.id) ?? null),
    ),
    create: jest.fn(async ({ data }: any) => {
      if (data.client_id && byKey(data)) throw p2002();
      const row = { id: 100 + rows.length, ...data };
      rows.push(row);
      return row;
    }),
  };
}

function build() {
  const expenses = table();
  const moments = table();
  const merges = table();
  const findMerge = merges.findUnique.getMockImplementation()!;
  merges.findUnique.mockImplementation(async (args: any) => {
    const merge = await findMerge(args);
    return (
      merge && {
        ...merge,
        expense: expenses.rows.find((e) => e.id === merge.expense_id),
      }
    );
  });
  const prisma = {
    trip: { findUnique: jest.fn(), update: jest.fn() },
    tripExpense: { ...expenses, update: jest.fn() },
    tripMoment: moments,
    tripExpenseClientMerge: merges,
  };
  const carAccess = { assertAccess: jest.fn() };
  const fuelSync = {
    convert: jest.fn().mockResolvedValue({}),
    mirrorRecordToExpense: jest.fn(),
  };
  const maintenance = {
    createMaintenanceRecord: jest.fn().mockResolvedValue({ id: 55 }),
    deleteMaintenanceRecord: jest.fn().mockResolvedValue(undefined),
    updateMaintenanceRecord: jest.fn(),
  };
  const vignettes = {
    validate: jest.fn(),
    create: jest.fn().mockResolvedValue(66),
    remove: jest.fn().mockResolvedValue(undefined),
    attach: jest.fn(async (rows: any[]) =>
      rows.map((r) => ({ ...r, vignette: null })),
    ),
  };
  const access = {
    hasCarAccess: jest.fn().mockResolvedValue(true),
    deletableCheck: () => async () => false,
  };
  const duplicates = {
    findForTrip: jest.fn().mockResolvedValue(null),
    expenseFillPatch: jest.fn().mockReturnValue({}),
    possibleDuplicate: jest.fn(),
  };
  const unused = {} as any;
  const service = new TripService(
    prisma as any,
    carAccess as any,
    unused,
    unused,
    unused,
    maintenance as any,
    fuelSync as any,
    vignettes as any,
    access as any,
    duplicates as any,
  );
  jest
    .spyOn(service as any, 'findTripOrNotFound')
    .mockImplementation(async (id: number) => ({ ...trip, id }));
  return {
    service,
    prisma,
    expenses,
    moments,
    merges,
    maintenance,
    vignettes,
    duplicates,
  };
}

const expenseDto = (
  extra: Partial<CreateTripExpenseDto> = {},
): CreateTripExpenseDto =>
  ({
    category: 'FUEL',
    spent_at: '2026-12-02T10:00:00Z',
    description: 'Plin',
    amount: 200,
    currency: 'RON',
    ...extra,
  }) as CreateTripExpenseDto;
const momentDto = (
  extra: Partial<CreateTripMomentDto> = {},
): CreateTripMomentDto =>
  ({
    happened_at: '2026-12-02T10:00:00Z',
    text: 'Apus',
    ...extra,
  }) as CreateTripMomentDto;

describe('TripService repeated sends (client_id)', () => {
  it('returns the same expense with no second side effect', async () => {
    const { service, expenses, maintenance, vignettes, duplicates } = build();
    const dto = expenseDto({
      client_id: KEY,
      category: 'TOLLS',
      vignette: {} as any,
    });

    const first = await service.addExpense(1, dto, USER);
    const second = await service.addExpense(1, dto, USER);

    expect(second).toEqual(first);
    expect(expenses.rows).toHaveLength(1);
    expect(vignettes.create).toHaveBeenCalledTimes(1);
    expect(duplicates.findForTrip).toHaveBeenCalledTimes(1);
    expect(maintenance.createMaintenanceRecord).not.toHaveBeenCalled();
  });

  it("does not merge twice when the first send was merged into somebody else's expense", async () => {
    const { service, expenses, merges, duplicates } = build();
    expenses.rows.push({
      id: 9,
      trip_id: 1,
      user_id: OTHER_USER,
      client_id: null,
      maintenance_record_id: null,
    });
    const mergedWith = { by_user_name: 'Ana', source: 'trip' };
    duplicates.findForTrip.mockResolvedValue({
      verdict: 'same',
      sameUser: false,
      mergedWith,
      target: { kind: 'trip_expense', expense: expenses.rows[0] },
    });
    const dto = expenseDto({ client_id: KEY });

    const first = await service.addExpense(1, dto, USER);
    const second = await service.addExpense(1, dto, USER);

    expect(first).toMatchObject({ id: 9, merged_with: mergedWith });
    expect(second).toEqual(first);
    expect(expenses.rows).toHaveLength(1);
    expect(merges.rows).toHaveLength(1);
    expect(duplicates.findForTrip).toHaveBeenCalledTimes(1);
  });

  it('returns the same moment', async () => {
    const { service, moments } = build();

    const first = await service.addMoment(
      1,
      momentDto({ client_id: KEY }),
      USER,
    );
    const second = await service.addMoment(
      1,
      momentDto({ client_id: KEY }),
      USER,
    );

    expect(second).toStrictEqual(first);
    expect(moments.create).toHaveBeenCalledTimes(1);
  });

  it('keeps client_ids per user', async () => {
    const { service, expenses, moments } = build();

    const mine = await service.addExpense(
      1,
      expenseDto({ client_id: KEY, category: 'PARKING' }),
      USER,
    );
    const theirs = await service.addExpense(
      1,
      expenseDto({ client_id: KEY, category: 'PARKING' }),
      OTHER_USER,
    );
    await service.addMoment(1, momentDto({ client_id: KEY }), USER);
    await service.addMoment(1, momentDto({ client_id: KEY }), OTHER_USER);

    expect(theirs.id).not.toBe(mine.id);
    expect(expenses.rows).toHaveLength(2);
    expect(moments.rows).toHaveLength(2);
  });

  it('answers 409 CLIENT_ID_CONFLICT when the client_id belongs to another trip', async () => {
    const { service } = build();
    await service.addExpense(
      1,
      expenseDto({ client_id: KEY, category: 'PARKING' }),
      USER,
    );
    await service.addMoment(1, momentDto({ client_id: KEY }), USER);
    const conflict = { status: 409, response: { code: 'CLIENT_ID_CONFLICT' } };

    await expect(
      service.addExpense(
        3,
        expenseDto({ client_id: KEY, category: 'PARKING' }),
        USER,
      ),
    ).rejects.toMatchObject(conflict);
    await expect(
      service.addMoment(3, momentDto({ client_id: KEY }), USER),
    ).rejects.toMatchObject(conflict);
  });

  it("on a lost race returns the winner's row and removes its own refuel record", async () => {
    const { service, expenses, maintenance } = build();
    const winner = { id: 9, trip_id: 1, user_id: USER, client_id: KEY };
    // The other send commits between this one's lookup and its insert.
    maintenance.createMaintenanceRecord.mockImplementation(async () => {
      expenses.rows.push(winner);
      return { id: 55 };
    });

    const result = await service.addExpense(
      1,
      expenseDto({ client_id: KEY }),
      USER,
    );

    expect(result).toMatchObject({ id: 9 });
    expect(expenses.rows).toEqual([winner]);
    expect(maintenance.deleteMaintenanceRecord).toHaveBeenCalledWith(55, USER);
  });

  it("on a lost race returns the winner's moment", async () => {
    const { service, moments } = build();
    const winner = { id: 9, trip_id: 1, user_id: USER, client_id: KEY };
    moments.create.mockImplementationOnce(async () => {
      moments.rows.push(winner);
      throw p2002();
    });

    await expect(
      service.addMoment(1, momentDto({ client_id: KEY }), USER),
    ).resolves.toMatchObject(winner);
  });

  it('without client_id creates every time', async () => {
    const { service, expenses, moments, merges, maintenance } = build();

    await service.addExpense(1, expenseDto(), USER);
    await service.addExpense(1, expenseDto(), USER);
    await service.addMoment(1, momentDto(), USER);
    await service.addMoment(1, momentDto(), USER);

    expect(expenses.rows).toHaveLength(2);
    expect(moments.rows).toHaveLength(2);
    expect(maintenance.createMaintenanceRecord).toHaveBeenCalledTimes(2);
    expect(expenses.findUnique).not.toHaveBeenCalled();
    expect(merges.findUnique).not.toHaveBeenCalled();
  });
});

describe('client_id validation', () => {
  const errorsFor = async (cls: any, body: object) =>
    (
      await validate(plainToInstance(cls, body) as object, {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map((e) => e.property);

  it.each([
    ['expense', CreateTripExpenseDto, UpdateTripExpenseDto, expenseDto()],
    ['moment', CreateTripMomentDto, UpdateTripMomentDto, momentDto()],
  ])(
    'accepts only a UUID, only when creating (%s)',
    async (_name, create, update, body) => {
      expect(await errorsFor(create, { ...body, client_id: KEY })).toEqual([]);
      expect(await errorsFor(create, { ...body, client_id: 'abc' })).toEqual([
        'client_id',
      ]);
      expect(await errorsFor(update, { client_id: KEY })).toEqual([
        'client_id',
      ]);
    },
  );
});
