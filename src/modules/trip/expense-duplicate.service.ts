import { ConflictException, Injectable } from '@nestjs/common';
import {
  MaintenanceRecord,
  Prisma,
  ServiceType,
  TripExpense,
  TripExpenseCategory,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ExchangeRateService } from '../exchange-rate/exchange-rate.service';
import { hasTimeOfDay } from './trip-fuel-sync.service';
import {
  DupClassification,
  DupFacts,
  chooseCandidate,
  classifyDuplicate,
  isBlank,
  mergeNotes,
} from './expense-duplicate.rules';

/** Shown to the user whose entry was folded into one somebody else already logged. */
export interface MergedWith {
  by_user_name: string;
  /** Where the entry that absorbed it lives: a trip expense (also when mirrored in Istoric) or an Istoric-only record. */
  source: 'istoric' | 'trip';
}

export type DuplicateKind = 'trip_expense' | 'maintenance_record';
export interface DuplicateRef {
  kind: DuplicateKind;
  id: number;
}
export type DuplicateResolution = 'merge' | 'separate';

/** What somebody is logging right now (trip expense or Istoric record), in the shape the matcher needs. */
export interface DupIncoming {
  amount: number;
  currency: string;
  at: Date;
  timeKnown: boolean;
  liters?: number | null;
  kwh?: number | null;
  mileage?: number | null;
  notes?: string | null;
  description?: string | null;
  location_name?: string | null;
  country_code?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  location_source?: string | null;
}

export type RecordWithExpense = MaintenanceRecord & {
  trip_expense: TripExpense | null;
};
export type DupTarget =
  | { kind: 'maintenance_record'; record: RecordWithExpense }
  | { kind: 'trip_expense'; expense: TripExpense };
export interface DupHit {
  target: DupTarget;
  /** 'sure' merges silently; 'unsure' must be confirmed by the user (409 POSSIBLE_DUPLICATE). */
  verdict: 'sure' | 'unsure';
  /** The matching entry is the actor's own: never merged, only asked about (409 with same_user, answer 'separate' or cancel). */
  sameUser: boolean;
  mergedWith: MergedWith;
}

/** Fields a merge may fill on an Istoric record (UpdateMaintenanceRecordDto shape). */
export interface RecordFillPatch {
  mileage?: number;
  fuel_liters?: number;
  energy_kwh?: number;
  notes?: string;
  description?: string;
  service_date?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Finds the entry somebody ELSE already logged for the same purchase (shared cars / shared trips), applying the pure
 * rules of expense-duplicate.rules.ts. Candidates are restricted to the same trip + category (trip expenses) or the
 * same car + service type (Istoric records), the same UTC day and a different author; an Istoric record and the trip
 * expense it is linked to are one entry. Holds the matching and the only-if-empty merge patches; the callers
 * (TripService.addExpense, MaintenanceRecordService.createMaintenanceRecord) do the writes.
 */
@Injectable()
export class ExpenseDuplicateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exchangeRates: ExchangeRateService,
  ) {}

  /**
   * Trip expense create: same-category expenses of the trip and, for FUEL when `includeRecords`, the car's
   * ALIMENTARE records that are not linked to a trip expense yet (linked ones are covered through their expense).
   */
  async findForTrip(
    trip: { id: number; car_id: number },
    category: TripExpenseCategory,
    inc: DupIncoming,
    actorId: number,
    includeRecords: boolean,
  ): Promise<DupHit | null> {
    const found: Array<FoundDup> = [];
    const expenses = await this.prisma.tripExpense.findMany({
      where: { trip_id: trip.id, category, spent_at: dayRange(inc.at) },
    });
    for (const expense of expenses) {
      const cls = await this.classify(
        inc,
        expenseFacts(expense),
        expense.amount,
        expense.currency,
        null,
        expense.spent_at,
      );
      found.push({
        target: { kind: 'trip_expense', expense },
        author: expense.user_id,
        own: expense.user_id === actorId,
        ...cls,
      });
    }
    if (category === 'FUEL' && includeRecords) {
      const records = await this.prisma.maintenanceRecord.findMany({
        where: {
          car_id: trip.car_id,
          service_type: 'ALIMENTARE',
          service_date: dayRange(inc.at),
          trip_expense: null,
        },
        include: { trip_expense: true },
      });
      for (const record of records) {
        // Author unknown (legacy rows, imports): can't tell it from the actor's own refuel, so never a candidate.
        if (record.created_by_user_id == null) continue;
        const cls = await this.classify(
          inc,
          recordFacts(record),
          record.cost,
          record.currency,
          record.cost_ron,
          record.service_date,
        );
        found.push({
          target: { kind: 'maintenance_record', record },
          author: record.created_by_user_id,
          own: record.created_by_user_id === actorId,
          ...cls,
        });
      }
    }
    return this.toHit(found);
  }

  /** Istoric create: records of the car with the same service type (a linked expense's author counts, and its place). */
  async findForCar(
    carId: number,
    serviceType: ServiceType,
    inc: DupIncoming,
    actorId: number,
  ): Promise<DupHit | null> {
    const records = await this.prisma.maintenanceRecord.findMany({
      where: {
        car_id: carId,
        service_type: serviceType,
        service_date: dayRange(inc.at),
      },
      include: { trip_expense: true },
    });
    const found: Array<FoundDup> = [];
    for (const record of records) {
      const author =
        record.created_by_user_id ?? record.trip_expense?.user_id ?? null;
      if (author == null) continue;
      const cls = await this.classify(
        inc,
        recordFacts(record),
        record.cost,
        record.currency,
        record.cost_ron,
        record.service_date,
      );
      found.push({
        target: { kind: 'maintenance_record', record },
        author,
        own: author === actorId,
        ...cls,
      });
    }
    return this.toHit(found);
  }

  /** The entry the client chose with `merge_into`, inside the trip / car the request is about. */
  async resolveRef(
    ref: DuplicateRef,
    scope: { tripId?: number; carId?: number },
  ): Promise<DupHit | null> {
    if (ref.kind === 'trip_expense') {
      if (scope.tripId == null) return null;
      const expense = await this.prisma.tripExpense.findFirst({
        where: { id: ref.id, trip_id: scope.tripId },
      });
      return expense
        ? {
            target: { kind: 'trip_expense', expense },
            verdict: 'sure',
            sameUser: false,
            mergedWith: await this.mergedWith({
              kind: 'trip_expense',
              expense,
            }),
          }
        : null;
    }
    if (scope.carId == null) return null;
    const record = await this.prisma.maintenanceRecord.findFirst({
      where: { id: ref.id, car_id: scope.carId },
      include: { trip_expense: true },
    });
    return record
      ? {
          target: { kind: 'maintenance_record', record },
          verdict: 'sure',
          sameUser: false,
          mergedWith: await this.mergedWith({
            kind: 'maintenance_record',
            record,
          }),
        }
      : null;
  }

  /** 409 body for an UNSURE hit: the client resends with `duplicate_resolution` 'merge' (+ `merge_into`) or 'separate'. */
  possibleDuplicate(hit: DupHit): ConflictException {
    const t = hit.target;
    const candidate =
      t.kind === 'trip_expense'
        ? {
            kind: t.kind,
            id: t.expense.id,
            by_user_name: hit.mergedWith.by_user_name,
            date: t.expense.spent_at,
            amount: t.expense.amount,
            currency: t.expense.currency,
            category_or_type: t.expense.category,
            description: t.expense.description,
            location_name: t.expense.location_name,
          }
        : {
            kind: t.kind,
            id: t.record.id,
            by_user_name: hit.mergedWith.by_user_name,
            date: t.record.service_date,
            amount: t.record.cost,
            currency: t.record.currency,
            category_or_type: t.record.service_type,
            description: t.record.description,
            location_name: t.record.trip_expense?.location_name ?? null,
          };
    return new ConflictException({
      code: 'POSSIBLE_DUPLICATE',
      same_user: hit.sameUser,
      message: hit.sameUser
        ? 'You already logged something that looks the same'
        : 'This looks like an entry somebody else already logged',
      candidate,
    });
  }

  /** Only-if-empty fill of an Istoric record from the incoming entry (notes are appended when different). */
  recordFillPatch(
    record: MaintenanceRecord,
    inc: DupIncoming,
  ): RecordFillPatch {
    const patch: RecordFillPatch = {};
    if (record.mileage == null && inc.mileage != null)
      patch.mileage = inc.mileage;
    if (record.fuel_liters == null && inc.liters != null)
      patch.fuel_liters = inc.liters;
    if (record.energy_kwh == null && inc.kwh != null)
      patch.energy_kwh = inc.kwh;
    const notes = mergeNotes(record.notes, inc.notes);
    if (notes && notes !== (record.notes ?? '')) patch.notes = notes;
    if (isBlank(record.description) && !isBlank(inc.description))
      patch.description = inc.description!.trim();
    if (
      !hasTimeOfDay(record.service_date) &&
      inc.timeKnown &&
      hasTimeOfDay(inc.at)
    )
      patch.service_date = inc.at.toISOString();
    return patch;
  }

  /** Only-if-empty fill of a trip expense from the incoming entry (time, location, quantities, notes, description). */
  expenseFillPatch(
    expense: TripExpense,
    inc: DupIncoming,
  ): Prisma.TripExpenseUncheckedUpdateInput {
    const patch: Prisma.TripExpenseUncheckedUpdateInput = {};
    if (expense.mileage == null && inc.mileage != null)
      patch.mileage = inc.mileage;
    if (expense.fuel_liters == null && inc.liters != null)
      patch.fuel_liters = inc.liters;
    if (expense.energy_kwh == null && inc.kwh != null)
      patch.energy_kwh = inc.kwh;
    if (!expense.spent_time_known && inc.timeKnown) {
      patch.spent_at = inc.at;
      patch.spent_time_known = true;
    }
    const notes = mergeNotes(expense.notes, inc.notes);
    if (notes && notes !== (expense.notes ?? '')) patch.notes = notes;
    if (isBlank(expense.description) && !isBlank(inc.description))
      patch.description = inc.description!.trim();
    let location = false;
    if (isBlank(expense.location_name) && !isBlank(inc.location_name)) {
      patch.location_name = inc.location_name!.trim();
      location = true;
    }
    if (expense.country_code == null && inc.country_code != null) {
      patch.country_code = inc.country_code;
      location = true;
    }
    if (
      expense.latitude == null &&
      expense.longitude == null &&
      inc.latitude != null &&
      inc.longitude != null
    ) {
      patch.latitude = inc.latitude;
      patch.longitude = inc.longitude;
      location = true;
    }
    if (
      location &&
      expense.location_source == null &&
      inc.location_source != null
    )
      patch.location_source = inc.location_source;
    return patch;
  }

  /** Record-side patch mirroring an applied expense patch (the linked record holds the same refuel). Null = nothing to copy. */
  async recordPatchFromExpense(
    recordId: number,
    patch: Prisma.TripExpenseUncheckedUpdateInput,
    updated: TripExpense,
  ): Promise<RecordFillPatch | null> {
    const record = await this.prisma.maintenanceRecord.findUnique({
      where: { id: recordId },
    });
    if (!record) return null;
    const out: RecordFillPatch = {};
    if (patch.mileage !== undefined && updated.mileage != null)
      out.mileage = updated.mileage;
    if (patch.fuel_liters !== undefined && updated.fuel_liters != null)
      out.fuel_liters = updated.fuel_liters;
    if (patch.energy_kwh !== undefined && updated.energy_kwh != null)
      out.energy_kwh = updated.energy_kwh;
    if (patch.notes !== undefined && updated.notes != null)
      out.notes = updated.notes;
    if (patch.description !== undefined) out.description = updated.description;
    if (patch.spent_at !== undefined && !hasTimeOfDay(record.service_date))
      out.service_date = updated.spent_at.toISOString();
    return Object.keys(out).length ? out : null;
  }

  // ------------------------------------------------------------------ internals

  /** Classifies incoming vs one candidate; amounts are compared in RON when the currencies differ (no rate = no match). */
  private async classify(
    inc: DupIncoming,
    cand: DupFacts,
    candAmount: number,
    candCurrency: string,
    candRon: number | null,
    candAt: Date,
  ): Promise<DupClassification> {
    const a = this.incomingFacts(inc);
    const incCur = normalizeCurrency(inc.currency);
    const candCur = normalizeCurrency(candCurrency);
    if (incCur !== candCur) {
      const x = await this.toRon(inc.amount, incCur, inc.at);
      const y = candRon ?? (await this.toRon(candAmount, candCur, candAt));
      if (x == null || y == null) return { verdict: 'none', score: Infinity };
      a.amount = x;
      cand = { ...cand, amount: y };
    }
    return classifyDuplicate(a, cand);
  }

  private incomingFacts(inc: DupIncoming): DupFacts {
    return {
      amount: inc.amount,
      at: inc.at,
      timeKnown: inc.timeKnown,
      liters: inc.liters ?? null,
      kwh: inc.kwh ?? null,
      mileage: inc.mileage ?? null,
      lat: inc.latitude ?? null,
      lng: inc.longitude ?? null,
      place: inc.location_name ?? null,
    };
  }

  /** Another user's SURE match wins (auto-merge); otherwise the actor's own match (ask, never merge); otherwise another user's UNSURE one. */
  private async toHit(found: FoundDup[]): Promise<DupHit | null> {
    const others = chooseCandidate(found.filter((f) => !f.own));
    if (others?.verdict === 'sure')
      return {
        target: others.target,
        verdict: 'sure',
        sameUser: false,
        mergedWith: await this.mergedWith(others.target, others.author),
      };
    const mine = found
      .filter((f) => f.own && f.verdict !== 'none')
      .sort((x, y) => x.score - y.score)[0];
    if (mine)
      return {
        target: mine.target,
        verdict: 'unsure',
        sameUser: true,
        mergedWith: await this.mergedWith(mine.target, mine.author),
      };
    if (others)
      return {
        target: others.target,
        verdict: 'unsure',
        sameUser: false,
        mergedWith: await this.mergedWith(others.target, others.author),
      };
    return null;
  }

  private async mergedWith(
    target: DupTarget,
    author?: number,
  ): Promise<MergedWith> {
    const id =
      author ??
      (target.kind === 'trip_expense'
        ? target.expense.user_id
        : (target.record.created_by_user_id ??
          target.record.trip_expense?.user_id ??
          null));
    const u =
      id != null
        ? await this.prisma.user.findUnique({
            where: { id },
            select: { first_name: true, last_name: true },
          })
        : null;
    return {
      by_user_name: `${u?.first_name ?? ''} ${u?.last_name ?? ''}`.trim(),
      source:
        target.kind === 'trip_expense' || target.record.trip_expense
          ? 'trip'
          : 'istoric',
    };
  }

  private async toRon(
    amount: number,
    currency: string,
    at: Date,
  ): Promise<number | null> {
    if (currency === 'RON') return amount;
    const rate = await this.exchangeRates
      .getRonRate(currency, at)
      .catch(() => null);
    return rate ? amount * rate.rate : null;
  }
}

type FoundDup = {
  target: DupTarget;
  author: number;
  own: boolean;
} & DupClassification;

function expenseFacts(e: TripExpense): DupFacts {
  return {
    amount: e.amount,
    at: e.spent_at,
    timeKnown: e.spent_time_known,
    liters: e.fuel_liters,
    kwh: e.energy_kwh,
    mileage: e.mileage,
    lat: e.latitude,
    lng: e.longitude,
    place: e.location_name,
  };
}

/** A record's place comes from the trip expense it is linked to (Istoric has no location of its own). */
function recordFacts(r: RecordWithExpense): DupFacts {
  return {
    amount: r.cost,
    at: r.service_date,
    timeKnown: hasTimeOfDay(r.service_date),
    liters: r.fuel_liters,
    kwh: r.energy_kwh,
    mileage: r.mileage,
    lat: r.trip_expense?.latitude ?? null,
    lng: r.trip_expense?.longitude ?? null,
    place: r.trip_expense?.location_name ?? null,
  };
}

function dayRange(d: Date): { gte: Date; lt: Date } {
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return { gte: new Date(start), lt: new Date(start + DAY_MS) };
}

function normalizeCurrency(currency: string | null | undefined): string {
  return currency?.trim().toUpperCase() || 'RON';
}
