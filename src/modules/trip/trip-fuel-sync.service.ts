import { Injectable, Logger } from '@nestjs/common';
import { MaintenanceRecord, Trip, TripExpense } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ExchangeRateService } from '../exchange-rate/exchange-rate.service';
import { AttachmentMirrorService } from '../storage/attachment-mirror.service';
import { AttachmentCleanupService } from '../storage/attachment-cleanup.service';

/** The three columns that record an expense's conversion into the trip currency. */
export type TripConversion = Pick<
  TripExpense,
  'amount_trip' | 'exchange_rate' | 'exchange_rate_date'
>;
/** Istoric stores refuels as a date (midnight UTC) unless a trip expense gave them a real time. */
export const hasTimeOfDay = (d: Date): boolean =>
  d.getUTCHours() +
    d.getUTCMinutes() +
    d.getUTCSeconds() +
    d.getUTCMilliseconds() !==
  0;
const NO_CONVERSION: TripConversion = {
  amount_trip: null,
  exchange_rate: null,
  exchange_rate_date: null,
};

/**
 * Keeps a trip FUEL expense and the car's Istoric refuel (MaintenanceRecord ALIMENTARE) in step.
 * Holds no dependency on TripService / MaintenanceRecordService, so both can use it without a provider cycle.
 * The Istoric record is the source of truth for the money; the linked expense mirrors it.
 */
@Injectable()
export class TripFuelSyncService {
  private readonly logger = new Logger(TripFuelSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly exchangeRates: ExchangeRateService,
    private readonly attachments: AttachmentCleanupService,
    private readonly mirror: AttachmentMirrorService,
  ) {}

  /**
   * `amount` in `from` -> `to` (the trip currency) at the BNR rates in force on `at`, crossing via RON
   * (BNR publishes RON per unit). Same currency = rate 1. Never throws: when a rate is unavailable
   * the expense is saved unconverted (all three columns null).
   */
  async convert(
    amount: number,
    from: string,
    to: string,
    at: Date,
  ): Promise<TripConversion> {
    if (from === to)
      return {
        amount_trip: amount,
        exchange_rate: 1,
        exchange_rate_date: null,
      };
    const [src, dst] = await Promise.all([
      this.exchangeRates.getRonRate(from, at).catch(() => null),
      this.exchangeRates.getRonRate(to, at).catch(() => null),
    ]);
    if (!src || !dst) {
      this.logger.warn(
        `No exchange rate for ${from} -> ${to}; saving trip expense without conversion`,
      );
      return NO_CONVERSION;
    }
    const rate = src.rate / dst.rate;
    return {
      amount_trip: roundMoney(amount * rate),
      exchange_rate: rate,
      exchange_rate_date: src.date,
    };
  }

  /** The most recent trip of the car whose date range (whole days, end inclusive; open end = still going) covers `date`. */
  async findCoveringTrip(carId: number, date: Date): Promise<Trip | null> {
    const day = dayKey(date);
    const candidates = await this.prisma.trip.findMany({
      where: {
        car_id: carId,
        start_date: { lte: new Date(`${day}T23:59:59.999Z`) },
      },
      orderBy: [{ start_date: 'desc' }, { id: 'desc' }],
    });
    return (
      candidates.find((t) => t.end_date == null || day <= dayKey(t.end_date)) ??
      null
    );
  }

  /** Istoric create hook: mirrors a new ALIMENTARE record as a FUEL expense of the covering trip (if any). */
  async onRefuelCreated(
    record: MaintenanceRecord,
    userId: number,
  ): Promise<void> {
    if (record.service_type !== 'ALIMENTARE') return;
    try {
      const trip = await this.findCoveringTrip(
        record.car_id,
        record.service_date,
      );
      if (!trip) return;
      const currency = normalizeCurrency(record.currency);
      const expense = await this.prisma.tripExpense.create({
        data: {
          trip_id: trip.id,
          user_id: userId,
          category: 'FUEL',
          spent_at: record.service_date,
          spent_time_known: hasTimeOfDay(record.service_date),
          description: record.description,
          amount: record.cost,
          currency,
          ...(await this.convert(
            record.cost,
            currency,
            trip.currency,
            record.service_date,
          )),
          fuel_liters: record.fuel_liters,
          energy_kwh: record.energy_kwh,
          mileage: record.mileage,
          notes: record.notes,
          maintenance_record_id: record.id,
        },
      });
      await this.mirror.copyAll(
        'maintenance',
        record.id,
        'trip_expense',
        expense.id,
      );
    } catch (err) {
      // The refuel itself is already saved; a missing trip mirror must not fail the Istoric request.
      this.logger.error(
        `Could not link refuel ${record.id} to a trip: ${(err as Error).message}`,
      );
    }
  }

  /** Istoric update hook: copies the record's fields onto its linked expense (re-converting when money/date changed). */
  async onRefuelUpdated(record: MaintenanceRecord): Promise<void> {
    const expense = await this.prisma.tripExpense.findUnique({
      where: { maintenance_record_id: record.id },
      include: { trip: { select: { currency: true } } },
    });
    if (!expense) return;
    const currency = normalizeCurrency(record.currency);
    const conversionChanged =
      record.cost !== expense.amount ||
      currency !== expense.currency ||
      record.service_date.getTime() !== expense.spent_at.getTime();
    await this.prisma.tripExpense.update({
      where: { id: expense.id },
      data: {
        spent_at: record.service_date,
        // Only re-derive the flag when the timestamp changed; an unchanged one keeps what the user entered.
        ...(record.service_date.getTime() !== expense.spent_at.getTime()
          ? { spent_time_known: hasTimeOfDay(record.service_date) }
          : {}),
        description: record.description,
        amount: record.cost,
        currency,
        ...(conversionChanged
          ? await this.convert(
              record.cost,
              currency,
              expense.trip.currency,
              record.service_date,
            )
          : {}),
        fuel_liters: record.fuel_liters,
        energy_kwh: record.energy_kwh,
        mileage: record.mileage,
        notes: record.notes,
      },
    });
  }

  /** Id of the expense linked to a record (read before the record is deleted, since the delete cascades). */
  async linkedExpenseId(recordId: number): Promise<number | null> {
    const e = await this.prisma.tripExpense.findUnique({
      where: { maintenance_record_id: recordId },
      select: { id: true },
    });
    return e?.id ?? null;
  }

  /** Link just created from the expense side (existing expense turned FUEL): its receipts become photos of the new record. */
  async mirrorExpenseToRecord(
    expenseId: number,
    recordId: number,
  ): Promise<void> {
    await this.mirror.copyAll(
      'trip_expense',
      expenseId,
      'maintenance',
      recordId,
    );
  }

  /** Expense just linked to an existing record: the record's photos show on the expense too. */
  async mirrorRecordToExpense(
    recordId: number,
    expenseId: number,
  ): Promise<void> {
    await this.mirror.copyAll(
      'maintenance',
      recordId,
      'trip_expense',
      expenseId,
    );
  }

  /** Receipt photos of an expense that was removed by the record's cascade. */
  async removeExpenseAttachments(expenseId: number): Promise<void> {
    await this.attachments.removeFor(['trip_expense'], [expenseId]);
  }
}

function normalizeCurrency(currency: string | null | undefined): string {
  return currency?.trim().toUpperCase() || 'RON';
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}
