import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Trip, TripExpense, TripExpenseCategory, TripMoment } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CarAccessService } from '../car-access/car-access.service';
import { ExchangeRateService } from '../exchange-rate/exchange-rate.service';
import { AttachmentCleanupService } from '../storage/attachment-cleanup.service';
import { UploadService } from '../upload/upload.service';
import { MaintenanceRecordService } from '../maintenance-record/maintenance-record.service';
import { CreateMaintenanceRecordDto } from '../maintenance-record/dto/create-maintenance-record.dto';
import { UpdateMaintenanceRecordDto } from '../maintenance-record/dto/update-maintenance-record.dto';
import { ServiceType } from '../document/enum/service-type.enum';
import { ServiceCategory } from '../document/enum/service-category.enum';
import { TripConversion, TripFuelSyncService } from './trip-fuel-sync.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { UpdateTripDto } from './dto/update-trip.dto';
import { CreateTripExpenseDto } from './dto/create-trip-expense.dto';
import { UpdateTripExpenseDto } from './dto/update-trip-expense.dto';
import { CreateTripMomentDto } from './dto/create-trip-moment.dto';
import { UpdateTripMomentDto } from './dto/update-trip-moment.dto';
import { FinishTripDto, TripHighlightDto, TripPhotoDto, TripSummaryDto } from './dto/trip.dto';

export type TripWithSummary = Trip & { summary: TripSummaryDto };
export type TripDetail = TripWithSummary & { expenses: TripExpense[]; moments: TripMoment[] };

/** Everything the Jurnal story generator needs about a trip (no plate/VIN, no user ids). */
export interface TripStoryContext {
  trip: {
    name: string;
    destination: string | null;
    start_date: Date;
    end_date: Date | null;
    finished_at: Date | null;
    start_mileage: number | null;
    end_mileage: number | null;
    currency: string;
    budget: number | null;
    summary: TripSummaryDto;
  };
  car: { make: string; model: string; variant: string | null; year: number | null; engine: string | null; fuel_type: string | null };
  expenses: Array<{
    category: TripExpenseCategory;
    spent_at: Date;
    spent_time_known: boolean;
    description: string;
    amount: number;
    currency: string;
    amount_trip: number | null;
    location_name: string | null;
    country_code: string | null;
  }>;
  moments: Array<{
    happened_at: Date;
    happened_time_known: boolean;
    text: string;
    rating: number | null;
    location_name: string | null;
    /** The expense this memory is attached to, if any. */
    expense: {
      category: TripExpenseCategory;
      description: string;
      amount: number;
      currency: string;
      location_name: string | null;
    } | null;
  }>;
  photos: TripPhotoDto[];
}

@Injectable()
export class TripService {
  private readonly logger = new Logger(TripService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly carAccess: CarAccessService,
    private readonly exchangeRates: ExchangeRateService,
    private readonly attachments: AttachmentCleanupService,
    private readonly uploads: UploadService,
    private readonly maintenance: MaintenanceRecordService,
    private readonly fuelSync: TripFuelSyncService,
  ) {}

  // ------------------------------------------------------------------ trips

  async listByCar(carId: number, userId: number): Promise<TripWithSummary[]> {
    await this.carAccess.assertHasAccess(carId, userId);
    const trips = await this.prisma.trip.findMany({
      where: { car_id: carId },
      orderBy: [{ start_date: 'desc' }, { id: 'desc' }],
      include: { expenses: true, _count: { select: { moments: true } } },
    });
    return trips.map(({ expenses, _count, ...trip }) => ({ ...trip, summary: summarize(expenses, _count.moments) }));
  }

  async createTrip(dto: CreateTripDto, userId: number): Promise<TripWithSummary> {
    await this.carAccess.assertHasAccess(dto.car_id, userId);
    const trip = await this.prisma.trip.create({
      data: {
        car_id: dto.car_id,
        user_id: userId,
        name: dto.name,
        destination: dto.destination?.trim() || null,
        start_date: new Date(dto.start_date),
        end_date: dto.end_date ? new Date(dto.end_date) : null,
        currency: normalizeCurrency(dto.currency),
        budget: dto.budget ?? null,
        start_mileage: dto.start_mileage ?? null,
        end_mileage: dto.end_mileage ?? null,
        notes: dto.notes ?? null,
      },
    });
    return { ...trip, summary: summarize([], 0) };
  }

  async getTrip(id: number, userId: number): Promise<TripDetail> {
    const trip = await this.findTripOrNotFound(id, userId);
    const expenses = await this.prisma.tripExpense.findMany({
      where: { trip_id: id },
      orderBy: [{ spent_at: 'desc' }, { id: 'desc' }],
    });
    const moments = await this.prisma.tripMoment.findMany({
      where: { trip_id: id },
      orderBy: [{ happened_at: 'desc' }, { id: 'desc' }],
    });
    return { ...trip, summary: summarize(expenses, moments.length), expenses, moments };
  }

  async updateTrip(id: number, dto: UpdateTripDto, userId: number): Promise<TripWithSummary> {
    const existing = await this.findTripOrNotFound(id, userId);
    rejectNull(dto, ['name', 'start_date', 'currency']);
    const newCurrency = dto.currency !== undefined ? normalizeCurrency(dto.currency) : undefined;

    const trip = await this.prisma.trip.update({
      where: { id },
      data: {
        name: dto.name,
        destination: dto.destination !== undefined ? dto.destination?.trim() || null : undefined,
        start_date: dto.start_date ? new Date(dto.start_date) : undefined,
        end_date: dto.end_date !== undefined ? (dto.end_date ? new Date(dto.end_date) : null) : undefined,
        currency: newCurrency,
        budget: dto.budget,
        start_mileage: dto.start_mileage,
        end_mileage: dto.end_mileage,
        notes: dto.notes,
      },
    });

    let expenses = await this.prisma.tripExpense.findMany({ where: { trip_id: id } });
    if (newCurrency !== undefined && newCurrency !== existing.currency) {
      expenses = await Promise.all(expenses.map(async e =>
        this.prisma.tripExpense.update({
          where: { id: e.id },
          data: await this.convert(e.amount, e.currency, newCurrency, e.spent_at),
        })));
    }
    const momentCount = await this.prisma.tripMoment.count({ where: { trip_id: id } });
    return { ...trip, summary: summarize(expenses, momentCount) };
  }

  async deleteTrip(id: number, userId: number): Promise<Trip> {
    await this.findTripOrNotFound(id, userId);
    const expenseIds = (await this.prisma.tripExpense.findMany({ where: { trip_id: id }, select: { id: true } })).map(e => e.id);
    const momentIds = (await this.prisma.tripMoment.findMany({ where: { trip_id: id }, select: { id: true } })).map(m => m.id);
    const trip = await this.prisma.trip.delete({ where: { id } });
    await this.attachments.removeFor(['trip_expense'], expenseIds);
    await this.attachments.removeFor(['trip_moment'], momentIds);
    return trip;
  }

  /** Marks the trip finished (unlocks the AI story); end date defaults to today, mileage is optional. */
  async finishTrip(id: number, dto: FinishTripDto, userId: number): Promise<TripDetail> {
    const trip = await this.findTripOrNotFound(id, userId);
    const endDate = dto.end_date ? new Date(dto.end_date) : startOfTodayUtc();
    if (endDate.getTime() < trip.start_date.getTime()) {
      throw new BadRequestException({ code: 'TRIP_INVALID_END_DATE', message: 'end_date must not be before start_date' });
    }
    if (dto.end_mileage != null && trip.start_mileage != null && dto.end_mileage < trip.start_mileage) {
      throw new BadRequestException({ code: 'TRIP_INVALID_END_MILEAGE', message: 'end_mileage must not be below start_mileage' });
    }
    await this.prisma.trip.update({
      where: { id },
      data: {
        finished_at: new Date(),
        end_date: endDate,
        ...(dto.end_mileage != null ? { end_mileage: dto.end_mileage } : {}),
      },
    });
    return this.getTrip(id, userId);
  }

  /** Reopens a finished trip (end_date and end_mileage are kept). */
  async reopenTrip(id: number, userId: number): Promise<TripDetail> {
    await this.findTripOrNotFound(id, userId);
    await this.prisma.trip.update({ where: { id }, data: { finished_at: null } });
    return this.getTrip(id, userId);
  }

  /** Data-driven key-point suggestions for the story (no AI); a kind is omitted when it does not apply. */
  async getHighlights(id: number, userId: number): Promise<TripHighlightDto[]> {
    const trip = await this.findTripOrNotFound(id, userId);
    const [expenses, moments] = await Promise.all([
      this.prisma.tripExpense.findMany({ where: { trip_id: id } }),
      this.prisma.tripMoment.findMany({ where: { trip_id: id }, include: { expense: { select: { description: true } } } }),
    ]);
    const summary = summarize(expenses, moments.length);
    const out: TripHighlightDto[] = [];
    const add = (key: string, params: Record<string, unknown>) => out.push({ id: key, key, params });

    const codes = [...new Set([...expenses, ...moments].map(x => x.country_code).filter((c): c is string => !!c))].sort();
    if (codes.length >= 1) add('countries', { codes });

    if (trip.start_mileage != null && trip.end_mileage != null && trip.end_mileage > trip.start_mileage) {
      add('distance', { km: trip.end_mileage - trip.start_mileage });
    }

    const dates = [trip.start_date, trip.end_date ?? trip.finished_at ?? summary.last_expense_at].filter((d): d is Date => !!d);
    if (dates.length === 2) {
      const days = Math.floor((startOfDayUtc(dates[1]) - startOfDayUtc(dates[0])) / 86_400_000) + 1;
      if (days >= 1) add('days', { days });
    }

    const nights = expenses.filter(e => e.category === 'ACCOMMODATION').length;
    if (nights > 0) add('nights', { count: nights });

    const rated = moments.filter(m => m.rating != null);
    const describe = (m: (typeof moments)[number]) => ({
      text: m.expense?.description ?? m.text.trim().slice(0, 60),
      location_name: m.location_name,
      rating: m.rating,
    });
    const best = [...rated].sort((a, b) => b.rating! - a.rating! || a.happened_at.getTime() - b.happened_at.getTime())[0];
    if (best && best.rating! >= 4) add('best_rated', describe(best));
    const worst = [...rated].sort((a, b) => a.rating! - b.rating! || a.happened_at.getTime() - b.happened_at.getTime())[0];
    if (worst && worst.rating! <= 2) add('worst_rated', describe(worst));

    const converted = expenses.filter(e => e.amount_trip != null);
    const priciest = [...converted].sort((a, b) => b.amount_trip! - a.amount_trip!)[0];
    if (priciest) {
      add('priciest', { description: priciest.description, amount: priciest.amount_trip, currency: trip.currency, location_name: priciest.location_name });
    }

    const top = summary.by_category[0];
    if (top && top.total > 0 && summary.total > 0) {
      add('top_category', { category: top.category, total: top.total, currency: trip.currency, percent: Math.round((top.total / summary.total) * 100) });
    }

    const busiest = [...summary.by_day].sort((a, b) => b.total - a.total)[0];
    if (busiest && summary.by_day.length >= 2) add('busiest_day', { date: busiest.date, total: busiest.total, currency: trip.currency });

    if (moments.length >= 3) add('moments', { count: moments.length });

    if (trip.budget != null && trip.budget > 0 && summary.total > 0) {
      const diff = Math.round(((summary.total - trip.budget) / trip.budget) * 100);
      if (diff > 0) add('over_budget', { percent: diff });
      else if (diff < 0) add('under_budget', { percent: -diff });
    }
    return out;
  }

  // ------------------------------------------------------------------ expenses

  async addExpense(tripId: number, dto: CreateTripExpenseDto, userId: number): Promise<TripExpense> {
    const trip = await this.findTripOrNotFound(tripId, userId);
    const spentAt = new Date(dto.spent_at);
    const currency = normalizeCurrency(dto.currency);
    // A FUEL expense is the same refuel as an Istoric ALIMENTARE record: create that first, then link it.
    const record = dto.category === 'FUEL'
      ? await this.maintenance.createMaintenanceRecord(
        refuelRecord({ ...dto, currency, spent_at: spentAt, fuel_liters: dto.fuel_liters ?? null, energy_kwh: dto.energy_kwh ?? null, mileage: dto.mileage ?? null, notes: dto.notes ?? null }, trip.car_id),
        userId, { skipTripSync: true })
      : null;
    let created: TripExpense;
    try {
      created = await this.prisma.tripExpense.create({
      data: {
        trip_id: tripId,
        user_id: userId,
        category: dto.category,
        spent_at: spentAt,
        spent_time_known: dto.spent_time_known ?? true,
        description: dto.description,
        amount: dto.amount,
        currency,
        ...(await this.convert(dto.amount, currency, trip.currency, spentAt)),
        fuel_liters: dto.fuel_liters ?? null,
        energy_kwh: dto.energy_kwh ?? null,
        mileage: dto.mileage ?? null,
        maintenance_record_id: record?.id ?? null,
        location_name: dto.location_name?.trim() || null,
        country_code: dto.country_code ?? null,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        location_source: dto.location_source ?? null,
        notes: dto.notes ?? null,
      },
    });
    } catch (err) {
      // Both rows or neither: the expense failed, so take the just-created refuel back out of Istoric.
      if (record) await this.maintenance.deleteMaintenanceRecord(record.id, userId).catch(() => undefined);
      throw err;
    }
    await this.extendTripDates(trip, spentAt);
    return created;
  }

  async updateExpense(expenseId: number, dto: UpdateTripExpenseDto, userId: number): Promise<TripExpense> {
    rejectNull(dto, ['category', 'spent_at', 'spent_time_known', 'description', 'amount', 'currency']);
    const { expense, trip } = await this.findExpenseOrNotFound(expenseId, userId);

    const amount = dto.amount ?? expense.amount;
    const currency = dto.currency !== undefined ? normalizeCurrency(dto.currency) : expense.currency;
    const spentAt = dto.spent_at ? new Date(dto.spent_at) : expense.spent_at;
    const conversionChanged = amount !== expense.amount
      || currency !== expense.currency
      || spentAt.getTime() !== expense.spent_at.getTime();

    const category = dto.category ?? expense.category;
    const merged = {
      description: dto.description ?? expense.description,
      amount,
      currency,
      spent_at: spentAt,
      fuel_liters: dto.fuel_liters !== undefined ? dto.fuel_liters : expense.fuel_liters,
      energy_kwh: dto.energy_kwh !== undefined ? dto.energy_kwh : expense.energy_kwh,
      mileage: dto.mileage !== undefined ? dto.mileage : expense.mileage,
      notes: dto.notes !== undefined ? dto.notes : expense.notes,
    };
    // Link bookkeeping: FUEL expenses mirror an Istoric refuel. recordId = link after this update.
    let recordId = expense.maintenance_record_id;
    let createdRecordId: number | null = null;
    let recordToDelete: number | null = null;
    if (category === 'FUEL' && recordId != null) {
      await this.maintenance.updateMaintenanceRecord(recordId, refuelRecord(merged, trip.car_id) as UpdateMaintenanceRecordDto, userId, { skipTripSync: true });
    } else if (category === 'FUEL') {
      createdRecordId = recordId = (await this.maintenance.createMaintenanceRecord(refuelRecord(merged, trip.car_id), userId, { skipTripSync: true })).id;
    } else if (recordId != null) {
      recordToDelete = recordId;
      recordId = null;
    }

    let updated: TripExpense;
    try {
      updated = await this.prisma.tripExpense.update({
      where: { id: expenseId },
      data: {
        category: dto.category,
        spent_at: dto.spent_at ? spentAt : undefined,
        spent_time_known: dto.spent_time_known,
        description: dto.description,
        amount: dto.amount,
        currency: dto.currency !== undefined ? currency : undefined,
        ...(conversionChanged ? await this.convert(amount, currency, trip.currency, spentAt) : {}),
        fuel_liters: dto.fuel_liters,
        energy_kwh: dto.energy_kwh,
        mileage: dto.mileage,
        maintenance_record_id: recordId,
        location_name: dto.location_name !== undefined ? dto.location_name?.trim() || null : undefined,
        country_code: dto.country_code,
        latitude: dto.latitude,
        longitude: dto.longitude,
        location_source: dto.location_source,
        notes: dto.notes,
      },
    });
    } catch (err) {
      if (createdRecordId != null) await this.maintenance.deleteMaintenanceRecord(createdRecordId, userId).catch(() => undefined);
      throw err;
    }
    // FUEL -> other category: the refuel no longer belongs in Istoric (the expense was unlinked first, so it survives).
    if (recordToDelete != null) await this.maintenance.deleteMaintenanceRecord(recordToDelete, userId);
    if (dto.spent_at) await this.extendTripDates(trip, spentAt);
    return updated;
  }

  async deleteExpense(expenseId: number, userId: number): Promise<TripExpense> {
    const { expense: existing } = await this.findExpenseOrNotFound(expenseId, userId);
    if (existing.maintenance_record_id != null) {
      // Deleting the Istoric refuel removes this expense (FK cascade) and its receipt photos.
      await this.maintenance.deleteMaintenanceRecord(existing.maintenance_record_id, userId);
      return existing;
    }
    const expense = await this.prisma.tripExpense.delete({ where: { id: expenseId } });
    await this.attachments.removeFor(['trip_expense'], [expenseId]);
    return expense;
  }

  // ------------------------------------------------------------------ moments

  async addMoment(tripId: number, dto: CreateTripMomentDto, userId: number): Promise<TripMoment> {
    const trip = await this.findTripOrNotFound(tripId, userId);
    const text = dto.text?.trim() ?? '';
    const rating = dto.rating ?? null;
    if (dto.expense_id != null) await this.assertExpenseInTrip(dto.expense_id, tripId);
    const created = await this.prisma.tripMoment.create({
      data: {
        trip_id: tripId,
        user_id: userId,
        expense_id: dto.expense_id ?? null,
        happened_at: new Date(dto.happened_at),
        happened_time_known: dto.happened_time_known ?? true,
        text,
        rating,
        location_name: dto.location_name?.trim() || null,
        country_code: dto.country_code ?? null,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        location_source: dto.location_source ?? null,
      },
    });
    await this.extendTripDates(trip, created.happened_at);
    return created;
  }

  async updateMoment(momentId: number, dto: UpdateTripMomentDto, userId: number): Promise<TripMoment> {
    rejectNull(dto, ['happened_at', 'happened_time_known']);
    const { moment, trip } = await this.findMomentOrNotFound(momentId, userId);
    const text = dto.text !== undefined ? dto.text?.trim() ?? '' : moment.text;
    const rating = dto.rating !== undefined ? dto.rating : moment.rating;
    if (dto.expense_id != null) await this.assertExpenseInTrip(dto.expense_id, moment.trip_id);
    const updated = await this.prisma.tripMoment.update({
      where: { id: momentId },
      data: {
        happened_at: dto.happened_at ? new Date(dto.happened_at) : undefined,
        happened_time_known: dto.happened_time_known,
        text: dto.text !== undefined ? text : undefined,
        expense_id: dto.expense_id,
        rating: dto.rating,
        location_name: dto.location_name !== undefined ? dto.location_name?.trim() || null : undefined,
        country_code: dto.country_code,
        latitude: dto.latitude,
        longitude: dto.longitude,
        location_source: dto.location_source,
      },
    });
    if (dto.happened_at) await this.extendTripDates(trip, updated.happened_at);
    return updated;
  }

  async deleteMoment(momentId: number, userId: number): Promise<TripMoment> {
    await this.findMomentOrNotFound(momentId, userId);
    const moment = await this.prisma.tripMoment.delete({ where: { id: momentId } });
    await this.attachments.removeFor(['trip_moment'], [momentId]);
    return moment;
  }

  // ------------------------------------------------------------------ photos & story

  /** Photos of the trip's memories (moments), in the order they happened. */
  async getPhotos(tripId: number, userId: number): Promise<TripPhotoDto[]> {
    await this.findTripOrNotFound(tripId, userId);
    return this.collectPhotos(tripId);
  }

  /** Input for the AI story: the trip, its car (no plate/VIN), expenses, moments and photos. */
  async getTripStoryContext(tripId: number, userId: number): Promise<TripStoryContext> {
    const trip = await this.findTripOrNotFound(tripId, userId);
    const [car, expenses, allMoments, photos] = await Promise.all([
      this.prisma.car.findUniqueOrThrow({
        where: { id: trip.car_id },
        // Deliberately no plate or VIN (same as the journal assistant).
        select: { make: true, model: true, variant: true, year: true, engine: true, fuel_type: true },
      }),
      this.prisma.tripExpense.findMany({ where: { trip_id: tripId }, orderBy: [{ spent_at: 'asc' }, { id: 'asc' }] }),
      this.prisma.tripMoment.findMany({
        where: { trip_id: tripId },
        orderBy: [{ happened_at: 'asc' }, { id: 'asc' }],
        include: { expense: { select: { category: true, description: true, amount: true, currency: true, location_name: true } } },
      }),
      this.collectPhotos(tripId),
    ]);
    // A memory with no text, no rating and no photo is an empty shell (e.g. its photo upload failed): ignore it.
    const photoMomentIds = new Set(photos.map(p => p.context_id));
    const moments = allMoments.filter(m => m.text.trim() || m.rating != null || photoMomentIds.has(m.id));
    return {
      trip: {
        name: trip.name,
        destination: trip.destination,
        start_date: trip.start_date,
        end_date: trip.end_date,
        finished_at: trip.finished_at,
        start_mileage: trip.start_mileage,
        end_mileage: trip.end_mileage,
        currency: trip.currency,
        budget: trip.budget,
        summary: summarize(expenses, moments.length),
      },
      car,
      expenses: expenses.map(e => ({
        category: e.category,
        spent_at: e.spent_at,
        spent_time_known: e.spent_time_known,
        description: e.description,
        amount: e.amount,
        currency: e.currency,
        amount_trip: e.amount_trip,
        location_name: e.location_name,
        country_code: e.country_code,
      })),
      moments: moments.map(m => ({
        happened_at: m.happened_at,
        happened_time_known: m.happened_time_known,
        text: m.text,
        rating: m.rating,
        location_name: m.location_name,
        expense: m.expense,
      })),
      photos,
    };
  }

  private async collectPhotos(tripId: number): Promise<TripPhotoDto[]> {
    const moments = await this.prisma.tripMoment.findMany({
      where: { trip_id: tripId },
      select: { id: true, expense_id: true, happened_at: true, text: true, location_name: true },
    });
    const parents = new Map(moments.map(m => [m.id, m]));

    const files = await this.prisma.uploadedFile.findMany({
      where: {
        status: 'UPLOADED',
        mime_type: { startsWith: 'image/' },
        context_type: 'trip_moment',
        context_id: { in: moments.map(m => m.id) },
      },
    });
    const items = await Promise.all(files.map(async f => {
      const parent = parents.get(f.context_id!)!;
      return {
        photo: {
          id: f.id,
          url: await this.uploads.createReadUrlForKey(f.file_key),
          thumb_url: await this.uploads.createThumbUrlForKey(f.file_key),
          context_type: f.context_type,
          context_id: f.context_id!,
          expense_id: parent.expense_id,
          taken_at: parent.happened_at,
          caption: parent.text.slice(0, 80),
          location_name: parent.location_name,
        } as TripPhotoDto,
        order: f.id,
      };
    }));
    return items
      .sort((a, b) => a.photo.taken_at.getTime() - b.photo.taken_at.getTime() || a.order - b.order)
      .map(i => i.photo);
  }

  // ------------------------------------------------------------------ helpers

  /**
   * An UNFINISHED trip's dates are only a plan: an expense / memory dated outside start..end (calendar days, UTC like
   * the date columns) stretches the range to that day. Finished trips keep their dates.
   */
  private async extendTripDates(trip: Trip, at: Date): Promise<void> {
    if (trip.finished_at) return;
    const day = startOfDayUtc(at);
    const data: { start_date?: Date; end_date?: Date } = {};
    if (trip.end_date && day > startOfDayUtc(trip.end_date)) data.end_date = new Date(day);
    if (day < startOfDayUtc(trip.start_date)) data.start_date = new Date(day);
    if (Object.keys(data).length) await this.prisma.trip.update({ where: { id: trip.id }, data });
  }

  /** 400 TRIP_MOMENT_INVALID_EXPENSE unless the expense belongs to the trip. */
  private async assertExpenseInTrip(expenseId: number, tripId: number): Promise<void> {
    const expense = await this.prisma.tripExpense.findUnique({ where: { id: expenseId }, select: { trip_id: true } });
    if (!expense || expense.trip_id !== tripId) {
      throw new BadRequestException({ code: 'TRIP_MOMENT_INVALID_EXPENSE', message: 'The expense does not belong to this trip' });
    }
  }

  /** Not Found for both "missing" and "no access" so ids can't be probed (same as maintenance). */
  private async findTripOrNotFound(id: number, userId: number): Promise<Trip> {
    const trip = await this.prisma.trip.findUnique({ where: { id } });
    if (!trip) throw new NotFoundException('Trip not found');
    try {
      await this.carAccess.assertHasAccess(trip.car_id, userId);
    } catch {
      throw new NotFoundException('Trip not found');
    }
    return trip;
  }

  private async findExpenseOrNotFound(expenseId: number, userId: number): Promise<{ expense: TripExpense; trip: Trip }> {
    const expense = await this.prisma.tripExpense.findUnique({ where: { id: expenseId } });
    if (!expense) throw new NotFoundException('Expense not found');
    try {
      return { expense, trip: await this.findTripOrNotFound(expense.trip_id, userId) };
    } catch {
      throw new NotFoundException('Expense not found');
    }
  }

  private async findMomentOrNotFound(momentId: number, userId: number): Promise<{ moment: TripMoment; trip: Trip }> {
    const moment = await this.prisma.tripMoment.findUnique({ where: { id: momentId } });
    if (!moment) throw new NotFoundException('Moment not found');
    try {
      return { moment, trip: await this.findTripOrNotFound(moment.trip_id, userId) };
    } catch {
      throw new NotFoundException('Moment not found');
    }
  }

  /**
   * `amount` in `from` -> `to` (the trip currency) at the BNR rates in force on `at`, crossing via RON
   * (BNR publishes RON per unit). Same currency = rate 1. Never throws: when a rate is unavailable
   * the expense is saved unconverted (all three columns null).
   */
  private convert(amount: number, from: string, to: string, at: Date): Promise<TripConversion> {
    return this.fuelSync.convert(amount, from, to, at);
  }
}

function summarize(expenses: TripExpense[], momentCount: number): TripSummaryDto {
  const byCategory = new Map<TripExpenseCategory, { total: number; count: number }>();
  const byDay = new Map<string, number>();
  let total = 0;
  let unconverted = 0;
  let first: Date | null = null;
  let last: Date | null = null;

  for (const e of expenses) {
    if (!first || e.spent_at < first) first = e.spent_at;
    if (!last || e.spent_at > last) last = e.spent_at;
    const cat = byCategory.get(e.category) ?? { total: 0, count: 0 };
    cat.count++;
    byCategory.set(e.category, cat);
    if (e.amount_trip == null) {
      unconverted++;
      continue;
    }
    total += e.amount_trip;
    cat.total += e.amount_trip;
    const day = e.spent_at.toISOString().slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + e.amount_trip);
  }

  return {
    total: roundMoney(total),
    expense_count: expenses.length,
    moment_count: momentCount,
    unconverted_count: unconverted,
    by_category: [...byCategory.entries()]
      .map(([category, v]) => ({ category, total: roundMoney(v.total), count: v.count }))
      .sort((a, b) => b.total - a.total),
    by_day: [...byDay.entries()]
      .map(([date, t]) => ({ date, total: roundMoney(t) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    first_expense_at: first,
    last_expense_at: last,
  };
}

/** PartialType makes every field @IsOptional (null passes); required columns must not be nulled out. */
/** Istoric ALIMENTARE record payload for a trip FUEL expense (null optionals are sent as null so edits can clear them). */
function refuelRecord(
  e: { description: string; amount: number; currency: string; spent_at: Date; fuel_liters: number | null; energy_kwh: number | null; mileage: number | null; notes: string | null },
  carId: number,
): CreateMaintenanceRecordDto {
  return {
    car_id: carId,
    service_date: e.spent_at.toISOString(),
    description: e.description,
    service_type: ServiceType.ALIMENTARE,
    service_category: ServiceCategory.COMBUSTIBIL,
    cost: e.amount,
    currency: e.currency,
    fuel_liters: e.fuel_liters,
    energy_kwh: e.energy_kwh,
    mileage: e.mileage,
    notes: e.notes,
  } as unknown as CreateMaintenanceRecordDto;
}

function rejectNull(dto: object, fields: string[]): void {
  for (const f of fields) {
    if ((dto as Record<string, unknown>)[f] === null) throw new BadRequestException(`${f} must not be null`);
  }
}

function startOfDayUtc(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function startOfTodayUtc(): Date {
  return new Date(startOfDayUtc(new Date()));
}

function normalizeCurrency(currency: string | null | undefined): string {
  return currency?.trim().toUpperCase() || 'RON';
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
