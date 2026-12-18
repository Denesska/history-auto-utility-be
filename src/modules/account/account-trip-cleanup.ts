import type { Prisma } from '@prisma/client';

/**
 * Trip data of a user whose account is being deleted, collected BEFORE the deletion transaction.
 *
 * Trips on the user's own personal cars go away with those cars (FK cascade), but their attachments
 * (`uploaded_files`, no FK) must still be removed afterwards — including photos OTHER participants added.
 * Everything the user added elsewhere (expenses / memories in trips on other people's cars, or in trips
 * shared with them) is deleted explicitly, as are the trips they created on other people's cars.
 */
export interface AccountTripCleanupPlan {
  /** Expenses / memories of trips on the personal cars being deleted (any author): attachments to purge. */
  cascadedExpenseIds: number[];
  cascadedMomentIds: number[];
  /** The user's own expenses / memories outside those trips: deleted explicitly. */
  foreignExpenseIds: number[];
  foreignMomentIds: number[];
  /** Trips the user created on cars that are NOT being deleted. */
  foreignTripIds: number[];
}

type Reader = Pick<
  Prisma.TransactionClient,
  'tripExpense' | 'tripMoment' | 'trip'
>;

export async function planAccountTripCleanup(
  db: Reader,
  userId: number,
  deletedCarIds: number[],
): Promise<AccountTripCleanupPlan> {
  const onDeletedCar = { trip: { car_id: { in: deletedCarIds } } };
  const notOnDeletedCar = { trip: { car_id: { notIn: deletedCarIds } } };
  const ids = (rows: { id: number }[]) => rows.map((r) => r.id);
  const [
    cascadedExpenses,
    cascadedMoments,
    foreignExpenses,
    foreignMoments,
    foreignTrips,
  ] = await Promise.all([
    deletedCarIds.length
      ? db.tripExpense.findMany({ where: onDeletedCar, select: { id: true } })
      : Promise.resolve([]),
    deletedCarIds.length
      ? db.tripMoment.findMany({ where: onDeletedCar, select: { id: true } })
      : Promise.resolve([]),
    db.tripExpense.findMany({
      where: { user_id: userId, ...notOnDeletedCar },
      select: { id: true },
    }),
    db.tripMoment.findMany({
      where: { user_id: userId, ...notOnDeletedCar },
      select: { id: true },
    }),
    db.trip.findMany({
      where: { user_id: userId, car_id: { notIn: deletedCarIds } },
      select: { id: true },
    }),
  ]);
  return {
    cascadedExpenseIds: ids(cascadedExpenses),
    cascadedMomentIds: ids(cascadedMoments),
    foreignExpenseIds: ids(foreignExpenses),
    foreignMomentIds: ids(foreignMoments),
    foreignTripIds: ids(foreignTrips),
  };
}

/**
 * Runs inside the deletion transaction, BEFORE the personal cars are deleted.
 *
 * - The user's expenses / memories in other people's trips are deleted. A fuel expense that is also a refuel
 *   in the car's Istoric only loses the expense: the Istoric record is the car's own history and stays (like
 *   any other record the user created on a shared car); other people's memories linked to a deleted expense
 *   are kept and just unlinked (FK SetNull).
 * - A trip the user created on someone else's car is deleted when nobody else added anything to it;
 *   otherwise it stays for the other participants, without the user's notes (the creator row itself is the
 *   anonymized user record).
 * - The user's own trip-share rows (as invitee) are deleted.
 *
 * Returns the ids of the trips that were deleted.
 */
export async function applyAccountTripCleanup(
  tx: Pick<
    Prisma.TransactionClient,
    'tripExpense' | 'tripMoment' | 'trip' | 'tripUserAccess'
  >,
  userId: number,
  plan: AccountTripCleanupPlan,
): Promise<number[]> {
  if (plan.foreignMomentIds.length)
    await tx.tripMoment.deleteMany({
      where: { id: { in: plan.foreignMomentIds } },
    });
  if (plan.foreignExpenseIds.length)
    await tx.tripExpense.deleteMany({
      where: { id: { in: plan.foreignExpenseIds } },
    });

  const deletedTrips: number[] = [];
  for (const tripId of plan.foreignTripIds) {
    const [expenses, moments] = await Promise.all([
      tx.tripExpense.count({ where: { trip_id: tripId } }),
      tx.tripMoment.count({ where: { trip_id: tripId } }),
    ]);
    if (expenses + moments === 0) {
      await tx.trip.delete({ where: { id: tripId } }); // shares cascade
      deletedTrips.push(tripId);
    } else {
      await tx.trip.update({ where: { id: tripId }, data: { notes: null } });
    }
  }

  await tx.tripUserAccess.deleteMany({ where: { user_id: userId } });
  return deletedTrips;
}
