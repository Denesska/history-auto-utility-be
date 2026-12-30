import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CarStatus,
  Prisma,
  Trip,
  TripExpense,
  TripExpenseCategory,
  TripMoment,
} from '@prisma/client';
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
import { TripAccessService } from './trip-access.service';
import { TripConversion, TripFuelSyncService } from './trip-fuel-sync.service';
import { TripExpenseView, TripVignetteService } from './trip-vignette.service';
import {
  DupIncoming,
  DupHit,
  ExpenseDuplicateService,
  MergedWith,
} from './expense-duplicate.service';
import { hasTimeOfDay } from './trip-fuel-sync.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { UpdateTripDto } from './dto/update-trip.dto';
import { CreateTripExpenseDto } from './dto/create-trip-expense.dto';
import { UpdateTripExpenseDto } from './dto/update-trip-expense.dto';
import { CreateTripMomentDto } from './dto/create-trip-moment.dto';
import { UpdateTripMomentDto } from './dto/update-trip-moment.dto';
import {
  FinishTripDto,
  TripHighlightDto,
  TripOverviewItemDto,
  TripPhotoDto,
  TripSummaryDto,
} from './dto/trip.dto';
import { SharedTripDto } from './dto/trip-access.dto';

export type TripWithSummary = Trip & {
  summary: TripSummaryDto;
  can_delete: boolean;
};
type TripExpenseResult = TripExpenseView & { can_delete: boolean };
type TripMomentResult = TripMoment & { can_edit: boolean; can_delete: boolean };
export type TripDetail = TripWithSummary & {
  expenses: TripExpenseResult[];
  moments: TripMomentResult[];
  /** How the caller reaches the trip: through the car, or only because the trip was shared with them. */
  access: 'car' | 'shared';
  /** The caller may manage who the trip is shared with (trip creator or car owner). */
  can_share: boolean;
  /** The caller has access to the trip's car (false = shared-trip-only: no Istoric refuel, no vignette document). */
  car_access: boolean;
  /** Linked Journal entry: `open` = the caller can read it, `unpublished` = someone else's draft. */
  journal_entry_state: 'open' | 'unpublished' | null;
  /** false = someone else wrote the linked entry. */
  journal_entry_is_author: boolean;
};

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
  car: {
    make: string;
    model: string;
    variant: string | null;
    year: number | null;
    engine: string | null;
    fuel_type: string | null;
  };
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
    /** Matches `context_id` of the memory's photos. */
    id: number;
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
    private readonly vignettes: TripVignetteService,
    private readonly access: TripAccessService,
    private readonly duplicates: ExpenseDuplicateService,
  ) {}

  // ------------------------------------------------------------------ trips

  async listByCar(carId: number, userId: number): Promise<TripWithSummary[]> {
    await this.carAccess.assertHasAccess(carId, userId);
    const trips = await this.prisma.trip.findMany({
      where: { car_id: carId, hidden_by: { none: { user_id: userId } } },
      orderBy: [{ start_date: 'desc' }, { id: 'desc' }],
      include: { expenses: true, _count: { select: { moments: true } } },
    });
    const canDelete = this.access.deletableCheck(userId);
    return Promise.all(
      trips.map(async ({ expenses, _count, ...trip }) => ({
        ...trip,
        summary: summarize(expenses, _count.moments),
        can_delete: await canDelete(trip),
      })),
    );
  }

  /**
   * Every trip the user can open in the personal context: trips of their own / personally shared cars (not SOLD,
   * never organization cars) plus trips shared with them and accepted. One query, so a trip matching both is listed once.
   */
  async listAll(userId: number): Promise<TripOverviewItemDto[]> {
    const carIds = await this.carAccess.getAccessibleCarIds(userId);
    const trips = await this.prisma.trip.findMany({
      where: {
        hidden_by: { none: { user_id: userId } },
        OR: [
          {
            car_id: { in: carIds },
            car: { organization_id: null, status: { not: CarStatus.SOLD } },
          },
          {
            shared_users: {
              some: { user_id: userId, accepted_at: { not: null } },
            },
          },
        ],
      },
      orderBy: [{ start_date: 'desc' }, { id: 'desc' }],
      include: {
        expenses: true,
        _count: { select: { moments: true } },
        car: {
          select: {
            make: true,
            model: true,
            user_nicknames: {
              where: { user_id: userId },
              select: { nickname: true },
            },
          },
        },
      },
    });
    const accessible = new Set(carIds);
    const canDelete = this.access.deletableCheck(userId);
    return Promise.all(
      trips.map(async ({ expenses, _count, car, ...trip }) => ({
        ...trip,
        summary: summarize(expenses, _count.moments),
        car_label:
          car.user_nicknames[0]?.nickname || `${car.make} ${car.model}`.trim(),
        car_access: accessible.has(trip.car_id),
        can_delete: await canDelete(trip),
      })),
    );
  }

  async createTrip(
    dto: CreateTripDto,
    userId: number,
  ): Promise<TripWithSummary> {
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
    return { ...trip, summary: summarize([], 0), can_delete: true };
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
    const carAccess = await this.access.hasCarAccess(trip.car_id, userId);
    // A deleted entry clears journal_entry_id (onDelete: SetNull), so no row only ever means "none".
    const story = trip.journal_entry_id
      ? await this.prisma.blogEntry.findUnique({
          where: { id: trip.journal_entry_id },
          select: { user_id: true, status: true },
        })
      : null;
    const ownStory = !story || story.user_id === userId;
    return {
      ...trip,
      journal_entry_state: !story
        ? null
        : ownStory || story.status === 'PUBLISHED'
          ? 'open'
          : 'unpublished',
      journal_entry_is_author: ownStory,
      summary: summarize(expenses, moments.length),
      expenses: await this.withExpenseRights(
        await this.vignettes.attach(expenses),
        trip,
        userId,
        carAccess,
      ),
      moments: await this.withMomentRights(moments, trip, userId),
      access: carAccess ? 'car' : 'shared',
      can_share: await this.access.isTripAdmin(trip, userId),
      car_access: carAccess,
      can_delete: await this.access.deletableCheck(userId)(trip),
    };
  }

  /** Trips shared with the user (accepted and pending), shaped like the list items plus pending / creator / car label. */
  async getSharedTrips(userId: number): Promise<SharedTripDto[]> {
    const rows = await this.prisma.tripUserAccess.findMany({
      where: {
        user_id: userId,
        trip: { hidden_by: { none: { user_id: userId } } },
      },
      orderBy: { created_at: 'desc' },
      include: {
        trip: {
          include: {
            expenses: true,
            _count: { select: { moments: true } },
            car: { select: { make: true, model: true } },
            user: {
              select: {
                id: true,
                email: true,
                first_name: true,
                last_name: true,
                picture: true,
              },
            },
          },
        },
      },
    });
    const canDelete = this.access.deletableCheck(userId);
    const trips = await Promise.all(
      rows.map(
        async ({
          trip: { expenses, _count, car, user, ...trip },
          accepted_at,
        }) => ({
          ...trip,
          summary: summarize(expenses, _count.moments),
          pending: !accepted_at,
          accepted_at,
          car_label: `${car.make} ${car.model}`.trim(),
          creator: user,
          can_delete: !!accepted_at && (await canDelete(trip)),
        }),
      ),
    );
    return trips.sort(
      (a, b) => b.start_date.getTime() - a.start_date.getTime() || b.id - a.id,
    );
  }

  async updateTrip(
    id: number,
    dto: UpdateTripDto,
    userId: number,
  ): Promise<TripWithSummary> {
    const existing = await this.findTripOrNotFound(id, userId);
    rejectNull(dto, ['name', 'start_date', 'currency']);
    const newCurrency =
      dto.currency !== undefined ? normalizeCurrency(dto.currency) : undefined;

    const trip = await this.prisma.trip.update({
      where: { id },
      data: {
        name: dto.name,
        destination:
          dto.destination !== undefined
            ? dto.destination?.trim() || null
            : undefined,
        start_date: dto.start_date ? new Date(dto.start_date) : undefined,
        end_date:
          dto.end_date !== undefined
            ? dto.end_date
              ? new Date(dto.end_date)
              : null
            : undefined,
        currency: newCurrency,
        budget: dto.budget,
        start_mileage: dto.start_mileage,
        end_mileage: dto.end_mileage,
        notes: dto.notes,
      },
    });

    let expenses = await this.prisma.tripExpense.findMany({
      where: { trip_id: id },
    });
    if (newCurrency !== undefined && newCurrency !== existing.currency) {
      expenses = await Promise.all(
        expenses.map(async (e) =>
          this.prisma.tripExpense.update({
            where: { id: e.id },
            data: await this.convert(
              e.amount,
              e.currency,
              newCurrency,
              e.spent_at,
            ),
          }),
        ),
      );
    }
    const momentCount = await this.prisma.tripMoment.count({
      where: { trip_id: id },
    });
    return {
      ...trip,
      summary: summarize(expenses, momentCount),
      can_delete: await this.access.deletableCheck(userId)(trip),
    };
  }

  async deleteTrip(id: number, userId: number): Promise<Trip> {
    const existing = await this.findTripOrNotFound(id, userId);
    // Deleting also cleans up Istoric / Documents of the car; a shared-trip-only user can't touch those.
    if (!(await this.access.hasCarAccess(existing.car_id, userId))) {
      throw new ForbiddenException({
        code: 'TRIP_NO_CAR_ACCESS',
        message: 'Only users with access to the car can delete the trip',
      });
    }
    if (!(await this.access.deletableCheck(userId)(existing))) {
      throw new ForbiddenException({
        code: 'TRIP_DELETE_NOT_CREATOR',
        message: 'Only the trip creator can delete the trip for everyone',
      });
    }
    const expenseIds = (
      await this.prisma.tripExpense.findMany({
        where: { trip_id: id },
        select: { id: true },
      })
    ).map((e) => e.id);
    const momentIds = (
      await this.prisma.tripMoment.findMany({
        where: { trip_id: id },
        select: { id: true },
      })
    ).map((m) => m.id);
    const documentIds = (
      await this.prisma.tripExpense.findMany({
        where: { trip_id: id, document_id: { not: null } },
        select: { document_id: true },
      })
    ).map((e) => e.document_id);
    const trip = await this.prisma.trip.delete({ where: { id } });
    for (const documentId of documentIds)
      await this.vignettes.remove(documentId, userId);
    await this.attachments.removeFor(['trip_expense'], expenseIds);
    await this.attachments.removeFor(['trip_moment'], momentIds);
    return trip;
  }

  /** Marks the trip finished (unlocks the AI story); end date defaults to today, mileage is optional. */
  async finishTrip(
    id: number,
    dto: FinishTripDto,
    userId: number,
  ): Promise<TripDetail> {
    const trip = await this.findTripOrNotFound(id, userId);
    const endDate = dto.end_date ? new Date(dto.end_date) : startOfTodayUtc();
    if (endDate.getTime() < trip.start_date.getTime()) {
      throw new BadRequestException({
        code: 'TRIP_INVALID_END_DATE',
        message: 'end_date must not be before start_date',
      });
    }
    if (
      dto.end_mileage != null &&
      trip.start_mileage != null &&
      dto.end_mileage < trip.start_mileage
    ) {
      throw new BadRequestException({
        code: 'TRIP_INVALID_END_MILEAGE',
        message: 'end_mileage must not be below start_mileage',
      });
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
    await this.prisma.trip.update({
      where: { id },
      data: { finished_at: null },
    });
    return this.getTrip(id, userId);
  }

  /** Data-driven key-point suggestions for the story (no AI); a kind is omitted when it does not apply. */
  async getHighlights(id: number, userId: number): Promise<TripHighlightDto[]> {
    const trip = await this.findTripOrNotFound(id, userId);
    const [expenses, moments] = await Promise.all([
      this.prisma.tripExpense.findMany({ where: { trip_id: id } }),
      this.prisma.tripMoment.findMany({
        where: { trip_id: id },
        include: { expense: { select: { description: true } } },
      }),
    ]);
    const summary = summarize(expenses, moments.length);
    const out: TripHighlightDto[] = [];
    const add = (key: string, params: Record<string, unknown>) =>
      out.push({ id: key, key, params });

    const codes = [
      ...new Set(
        [...expenses, ...moments]
          .map((x) => x.country_code)
          .filter((c): c is string => !!c),
      ),
    ].sort();
    if (codes.length >= 1) add('countries', { codes });

    if (
      trip.start_mileage != null &&
      trip.end_mileage != null &&
      trip.end_mileage > trip.start_mileage
    ) {
      add('distance', { km: trip.end_mileage - trip.start_mileage });
    }

    const dates = [
      trip.start_date,
      trip.end_date ?? trip.finished_at ?? summary.last_expense_at,
    ].filter((d): d is Date => !!d);
    if (dates.length === 2) {
      const days =
        Math.floor(
          (startOfDayUtc(dates[1]) - startOfDayUtc(dates[0])) / 86_400_000,
        ) + 1;
      if (days >= 1) add('days', { days });
    }

    const nights = expenses.filter(
      (e) => e.category === 'ACCOMMODATION',
    ).length;
    if (nights > 0) add('nights', { count: nights });

    const rated = moments.filter((m) => m.rating != null);
    const describe = (m: (typeof moments)[number]) => ({
      text: m.expense?.description ?? m.text.trim().slice(0, 60),
      location_name: m.location_name,
      rating: m.rating,
    });
    const best = [...rated].sort(
      (a, b) =>
        b.rating! - a.rating! ||
        a.happened_at.getTime() - b.happened_at.getTime(),
    )[0];
    if (best && best.rating! >= 4) add('best_rated', describe(best));
    const worst = [...rated].sort(
      (a, b) =>
        a.rating! - b.rating! ||
        a.happened_at.getTime() - b.happened_at.getTime(),
    )[0];
    if (worst && worst.rating! <= 2) add('worst_rated', describe(worst));

    const converted = expenses.filter((e) => e.amount_trip != null);
    const priciest = [...converted].sort(
      (a, b) => b.amount_trip! - a.amount_trip!,
    )[0];
    if (priciest) {
      add('priciest', {
        description: priciest.description,
        amount: priciest.amount_trip,
        currency: trip.currency,
        location_name: priciest.location_name,
      });
    }

    const top = summary.by_category[0];
    if (top && top.total > 0 && summary.total > 0) {
      add('top_category', {
        category: top.category,
        total: top.total,
        currency: trip.currency,
        percent: Math.round((top.total / summary.total) * 100),
      });
    }

    const busiest = [...summary.by_day].sort((a, b) => b.total - a.total)[0];
    if (busiest && summary.by_day.length >= 2)
      add('busiest_day', {
        date: busiest.date,
        total: busiest.total,
        currency: trip.currency,
      });

    if (moments.length >= 3) add('moments', { count: moments.length });

    if (trip.budget != null && trip.budget > 0 && summary.total > 0) {
      const diff = Math.round(
        ((summary.total - trip.budget) / trip.budget) * 100,
      );
      if (diff > 0) add('over_budget', { percent: diff });
      else if (diff < 0) add('under_budget', { percent: -diff });
    }
    return out;
  }

  // ------------------------------------------------------------------ expenses

  /**
   * Besides creating, an expense somebody else already logged for the same purchase (same trip + category, or for
   * FUEL the car's unlinked Istoric refuel) is merged into instead of duplicated (`merged_with` set, nothing created);
   * an unsure match or one of the caller's own throws 409 POSSIBLE_DUPLICATE until `duplicate_resolution` is sent.
   */
  async addExpense(
    tripId: number,
    dto: CreateTripExpenseDto,
    userId: number,
  ): Promise<TripExpenseResult & { merged_with?: MergedWith }> {
    const trip = await this.findTripOrNotFound(tripId, userId);
    const spentAt = new Date(dto.spent_at);
    const currency = normalizeCurrency(dto.currency);
    // Shared-trip-only users have no car access: no Istoric refuel, no vignette document.
    const carAccess = await this.access.hasCarAccess(trip.car_id, userId);
    if (dto.vignette) {
      if (dto.category !== 'TOLLS')
        throw new BadRequestException(
          'vignette is only allowed for TOLLS expenses',
        );
      if (!carAccess) throw noCarAccess();
      this.vignettes.validate(dto.vignette);
    }
    // A repeated send returns what the first one made, before duplicate detection sees it.
    const view = await this.createOnce(
      dto.client_id,
      () => this.findSentExpense(dto.client_id!, tripId, userId),
      () =>
        this.createOrMergeExpense(
          trip,
          dto,
          spentAt,
          currency,
          carAccess,
          userId,
        ),
    );
    return (await this.withExpenseRights([view], trip, userId, carAccess))[0];
  }

  private async createOrMergeExpense(
    trip: Trip,
    dto: CreateTripExpenseDto,
    spentAt: Date,
    currency: string,
    carAccess: boolean,
    userId: number,
  ): Promise<TripExpenseView & { merged_with?: MergedWith }> {
    if (dto.duplicate_resolution !== 'separate') {
      const merged = await this.mergeIfDuplicate(
        trip,
        dto,
        spentAt,
        currency,
        carAccess,
        userId,
      );
      if (merged) {
        if (dto.client_id) {
          await this.prisma.tripExpenseClientMerge.create({
            data: {
              user_id: userId,
              client_id: dto.client_id,
              expense_id: merged.id,
              ...merged.merged_with,
            },
          });
        }
        return merged;
      }
    }
    // A FUEL expense is the same refuel as an Istoric ALIMENTARE record: create that first, then link it.
    const record =
      dto.category === 'FUEL' && carAccess
        ? await this.maintenance.createMaintenanceRecord(
            refuelRecord(
              {
                ...dto,
                currency,
                spent_at: spentAt,
                fuel_liters: dto.fuel_liters ?? null,
                energy_kwh: dto.energy_kwh ?? null,
                mileage: dto.mileage ?? null,
                notes: dto.notes ?? null,
              },
              trip.car_id,
            ),
            userId,
            { skipTripSync: true, skipDuplicateCheck: true },
          )
        : null;
    // A vignette expense also buys the car's ROV document.
    const documentId = dto.vignette
      ? await this.vignettes.create(trip.car_id, userId, dto.vignette, {
          amount: dto.amount,
          currency,
          spentAt,
        })
      : null;
    let created: TripExpense;
    try {
      created = await this.prisma.tripExpense.create({
        data: {
          trip_id: trip.id,
          user_id: userId,
          client_id: dto.client_id ?? null,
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
          document_id: documentId,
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
      if (record)
        await this.maintenance
          .deleteMaintenanceRecord(record.id, userId)
          .catch(() => undefined);
      await this.vignettes.remove(documentId, userId);
      throw err;
    }
    await this.extendTripDates(trip, spentAt);
    return (await this.vignettes.attach([created]))[0];
  }

  /** null = no duplicate, create normally. Otherwise the existing entry that absorbed this one (or throws 409). */
  private async mergeIfDuplicate(
    trip: Trip,
    dto: CreateTripExpenseDto,
    spentAt: Date,
    currency: string,
    carAccess: boolean,
    userId: number,
  ): Promise<(TripExpenseView & { merged_with: MergedWith }) | null> {
    const incoming: DupIncoming = {
      amount: dto.amount,
      currency,
      at: spentAt,
      timeKnown: dto.spent_time_known ?? true,
      liters: dto.fuel_liters,
      kwh: dto.energy_kwh,
      mileage: dto.mileage,
      notes: dto.notes,
      description: dto.description,
      location_name: dto.location_name,
      country_code: dto.country_code,
      latitude: dto.latitude,
      longitude: dto.longitude,
      location_source: dto.location_source,
    };
    const wantsMerge = dto.duplicate_resolution === 'merge';
    let hit: DupHit | null;
    if (wantsMerge && dto.merge_into) {
      hit = await this.duplicates.resolveRef(dto.merge_into, {
        tripId: trip.id,
        carId: carAccess ? trip.car_id : undefined,
      });
      if (!hit)
        throw new NotFoundException('The entry to merge into was not found');
    } else {
      hit = await this.duplicates.findForTrip(
        trip,
        dto.category,
        incoming,
        userId,
        carAccess,
      );
    }
    if (!hit) return null;
    if (hit.sameUser || (hit.verdict === 'unsure' && !wantsMerge))
      throw this.duplicates.possibleDuplicate(hit);

    let target = hit.target;
    // A record that is the Istoric side of a trip expense is merged through that expense.
    if (
      target.kind === 'maintenance_record' &&
      target.record.trip_expense?.trip_id === trip.id
    )
      target = { kind: 'trip_expense', expense: target.record.trip_expense };
    if (target.kind === 'trip_expense') {
      const view = await this.mergeIntoExpense(
        target.expense,
        incoming,
        carAccess,
        userId,
      );
      return { ...view, merged_with: hit.mergedWith };
    }
    // An unlinked Istoric refuel: link a new expense of this trip to it instead of creating a second record.
    if (target.record.trip_expense) return null; // linked to another trip's expense: can't link twice, create separately
    const patch = this.duplicates.recordFillPatch(target.record, incoming);
    const record = Object.keys(patch).length
      ? await this.maintenance.updateMaintenanceRecord(
          target.record.id,
          patch as UpdateMaintenanceRecordDto,
          userId,
          { skipTripSync: true },
        )
      : target.record;
    const created = await this.prisma.tripExpense.create({
      data: {
        trip_id: trip.id,
        user_id: userId,
        client_id: dto.client_id ?? null,
        category: dto.category,
        spent_at: record.service_date,
        spent_time_known: hasTimeOfDay(record.service_date),
        description: record.description,
        amount: record.cost,
        currency: normalizeCurrency(record.currency),
        ...(await this.convert(
          record.cost,
          normalizeCurrency(record.currency),
          trip.currency,
          record.service_date,
        )),
        fuel_liters: record.fuel_liters,
        energy_kwh: record.energy_kwh,
        mileage: record.mileage,
        maintenance_record_id: record.id,
        location_name: dto.location_name?.trim() || null,
        country_code: dto.country_code ?? null,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        location_source: dto.location_source ?? null,
        notes: record.notes,
      },
    });
    await this.fuelSync.mirrorRecordToExpense(record.id, created.id);
    await this.extendTripDates(trip, record.service_date);
    return {
      ...(await this.vignettes.attach([created]))[0],
      merged_with: hit.mergedWith,
    };
  }

  /** Fills the empty fields of an existing expense from the incoming one and keeps its linked Istoric record in step. */
  private async mergeIntoExpense(
    expense: TripExpense,
    incoming: DupIncoming,
    carAccess: boolean,
    userId: number,
  ): Promise<TripExpenseView> {
    const patch = this.duplicates.expenseFillPatch(expense, incoming);
    const updated = Object.keys(patch).length
      ? await this.prisma.tripExpense.update({
          where: { id: expense.id },
          data: patch,
        })
      : expense;
    if (expense.maintenance_record_id != null && Object.keys(patch).length) {
      const recordPatch = await this.duplicates.recordPatchFromExpense(
        expense.maintenance_record_id,
        patch,
        updated,
      );
      if (recordPatch) {
        // Through the service when the caller can see Istoric (keeps the car's mileage in step); shared-trip-only users write the mirror directly.
        if (carAccess)
          await this.maintenance.updateMaintenanceRecord(
            expense.maintenance_record_id,
            recordPatch as UpdateMaintenanceRecordDto,
            userId,
            { skipTripSync: true },
          );
        else
          await this.prisma.maintenanceRecord.update({
            where: { id: expense.maintenance_record_id },
            data: {
              ...recordPatch,
              service_date: recordPatch.service_date
                ? new Date(recordPatch.service_date)
                : undefined,
            },
          });
      }
    }
    return (await this.vignettes.attach([updated]))[0];
  }

  async updateExpense(
    expenseId: number,
    dto: UpdateTripExpenseDto,
    userId: number,
  ): Promise<TripExpenseResult> {
    rejectNull(dto, [
      'category',
      'spent_at',
      'spent_time_known',
      'description',
      'amount',
      'currency',
    ]);
    const { expense, trip } = await this.findExpenseOrNotFound(
      expenseId,
      userId,
    );
    const carAccess = await this.access.hasCarAccess(trip.car_id, userId);
    // An expense mirrored in Istoric / Documents can only be edited by someone who can see those records.
    if (
      !carAccess &&
      (expense.maintenance_record_id != null ||
        expense.document_id != null ||
        dto.vignette)
    )
      throw noCarAccess();

    const amount = dto.amount ?? expense.amount;
    const currency =
      dto.currency !== undefined
        ? normalizeCurrency(dto.currency)
        : expense.currency;
    const spentAt = dto.spent_at ? new Date(dto.spent_at) : expense.spent_at;
    const conversionChanged =
      amount !== expense.amount ||
      currency !== expense.currency ||
      spentAt.getTime() !== expense.spent_at.getTime();

    const category = dto.category ?? expense.category;
    if (dto.vignette) {
      if (category !== 'TOLLS')
        throw new BadRequestException(
          'vignette is only allowed for TOLLS expenses',
        );
      this.vignettes.validate(dto.vignette);
    }
    const merged = {
      description: dto.description ?? expense.description,
      amount,
      currency,
      spent_at: spentAt,
      fuel_liters:
        dto.fuel_liters !== undefined ? dto.fuel_liters : expense.fuel_liters,
      energy_kwh:
        dto.energy_kwh !== undefined ? dto.energy_kwh : expense.energy_kwh,
      mileage: dto.mileage !== undefined ? dto.mileage : expense.mileage,
      notes: dto.notes !== undefined ? dto.notes : expense.notes,
    };
    // Link bookkeeping: FUEL expenses mirror an Istoric refuel. recordId = link after this update.
    let recordId = expense.maintenance_record_id;
    let createdRecordId: number | null = null;
    let recordToDelete: number | null = null;
    if (category === 'FUEL' && recordId != null) {
      await this.maintenance.updateMaintenanceRecord(
        recordId,
        refuelRecord(merged, trip.car_id) as UpdateMaintenanceRecordDto,
        userId,
        { skipTripSync: true },
      );
    } else if (category === 'FUEL' && carAccess) {
      createdRecordId = recordId = (
        await this.maintenance.createMaintenanceRecord(
          refuelRecord(merged, trip.car_id),
          userId,
          { skipTripSync: true, skipDuplicateCheck: true },
        )
      ).id;
    } else if (recordId != null) {
      recordToDelete = recordId;
      recordId = null;
    }

    // Vignette document: kept only while the expense is TOLLS and has a vignette; null/absent-with-category-change removes it.
    let documentId = expense.document_id;
    let documentToDelete: number | null = null;
    let createdDocumentId: number | null = null;
    if (category !== 'TOLLS' || dto.vignette === null) {
      documentToDelete = documentId;
      documentId = null;
    } else if (dto.vignette) {
      if (documentId != null)
        await this.vignettes.update(documentId, userId, dto.vignette, {
          amount,
          currency,
          spentAt,
        });
      else
        createdDocumentId = documentId = await this.vignettes.create(
          trip.car_id,
          userId,
          dto.vignette,
          { amount, currency, spentAt },
        );
    } else if (
      documentId != null &&
      (amount !== expense.amount || currency !== expense.currency)
    ) {
      await this.vignettes.syncPrice(documentId, userId, { amount, currency });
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
          ...(conversionChanged
            ? await this.convert(amount, currency, trip.currency, spentAt)
            : {}),
          fuel_liters: dto.fuel_liters,
          energy_kwh: dto.energy_kwh,
          mileage: dto.mileage,
          maintenance_record_id: recordId,
          document_id: documentId,
          location_name:
            dto.location_name !== undefined
              ? dto.location_name?.trim() || null
              : undefined,
          country_code: dto.country_code,
          latitude: dto.latitude,
          longitude: dto.longitude,
          location_source: dto.location_source,
          notes: dto.notes,
        },
      });
    } catch (err) {
      if (createdRecordId != null)
        await this.maintenance
          .deleteMaintenanceRecord(createdRecordId, userId)
          .catch(() => undefined);
      await this.vignettes.remove(createdDocumentId, userId);
      throw err;
    }
    await this.vignettes.remove(documentToDelete, userId);
    // The expense just became a refuel: photos it already had show on the new Istoric record too.
    if (createdRecordId != null)
      await this.fuelSync.mirrorExpenseToRecord(expenseId, createdRecordId);
    // FUEL -> other category: the refuel no longer belongs in Istoric (the expense was unlinked first, so it survives).
    if (recordToDelete != null)
      await this.maintenance.deleteMaintenanceRecord(recordToDelete, userId);
    if (dto.spent_at) await this.extendTripDates(trip, spentAt);
    return (
      await this.withExpenseRights(
        await this.vignettes.attach([updated]),
        trip,
        userId,
        carAccess,
      )
    )[0];
  }

  async deleteExpense(expenseId: number, userId: number): Promise<TripExpense> {
    const { expense: existing, trip } = await this.findExpenseOrNotFound(
      expenseId,
      userId,
    );
    if (
      (existing.maintenance_record_id != null ||
        existing.document_id != null) &&
      !(await this.access.hasCarAccess(trip.car_id, userId))
    ) {
      throw noCarAccess();
    }
    if (
      existing.user_id !== userId &&
      !(await this.isTripManager(trip, userId))
    ) {
      throw new ForbiddenException({
        code: 'TRIP_EXPENSE_DELETE_FORBIDDEN',
        message: 'Only the author or the trip manager can delete this expense',
      });
    }
    if (existing.maintenance_record_id != null) {
      // Deleting the Istoric refuel removes this expense (FK cascade) and its receipt photos.
      await this.maintenance.deleteMaintenanceRecord(
        existing.maintenance_record_id,
        userId,
      );
      return existing;
    }
    const expense = await this.prisma.tripExpense.delete({
      where: { id: expenseId },
    });
    await this.attachments.removeFor(['trip_expense'], [expenseId]);
    await this.vignettes.remove(existing.document_id, userId);
    return expense;
  }

  // ------------------------------------------------------------------ moments

  async addMoment(
    tripId: number,
    dto: CreateTripMomentDto,
    userId: number,
  ): Promise<TripMomentResult> {
    const trip = await this.findTripOrNotFound(tripId, userId);
    const text = dto.text?.trim() ?? '';
    const rating = dto.rating ?? null;
    const moment = await this.createOnce(
      dto.client_id,
      () => this.findSentMoment(dto.client_id!, tripId, userId),
      async () => {
        if (dto.expense_id != null)
          await this.assertExpenseInTrip(dto.expense_id, tripId);
        const created = await this.prisma.tripMoment.create({
          data: {
            trip_id: tripId,
            user_id: userId,
            client_id: dto.client_id ?? null,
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
            altitude_m: dto.altitude_m ?? null,
            speed_kmh: dto.speed_kmh ?? null,
          },
        });
        await this.extendTripDates(trip, created.happened_at);
        return created;
      },
    );
    return (await this.withMomentRights([moment], trip, userId))[0];
  }

  async updateMoment(
    momentId: number,
    dto: UpdateTripMomentDto,
    userId: number,
  ): Promise<TripMomentResult> {
    rejectNull(dto, ['happened_at', 'happened_time_known']);
    const { moment, trip } = await this.findMomentOrNotFound(momentId, userId);
    if (moment.user_id !== userId) {
      throw new ForbiddenException({
        code: 'TRIP_MOMENT_EDIT_FORBIDDEN',
        message: 'Only its author can edit this memory',
      });
    }
    const text =
      dto.text !== undefined ? (dto.text?.trim() ?? '') : moment.text;
    if (dto.expense_id != null)
      await this.assertExpenseInTrip(dto.expense_id, moment.trip_id);
    const updated = await this.prisma.tripMoment.update({
      where: { id: momentId },
      data: {
        happened_at: dto.happened_at ? new Date(dto.happened_at) : undefined,
        happened_time_known: dto.happened_time_known,
        text: dto.text !== undefined ? text : undefined,
        expense_id: dto.expense_id,
        rating: dto.rating,
        location_name:
          dto.location_name !== undefined
            ? dto.location_name?.trim() || null
            : undefined,
        country_code: dto.country_code,
        latitude: dto.latitude,
        longitude: dto.longitude,
        location_source: dto.location_source,
        altitude_m: dto.altitude_m,
        speed_kmh: dto.speed_kmh,
      },
    });
    if (dto.happened_at) await this.extendTripDates(trip, updated.happened_at);
    return (await this.withMomentRights([updated], trip, userId))[0];
  }

  async deleteMoment(momentId: number, userId: number): Promise<TripMoment> {
    const { moment: existing, trip } = await this.findMomentOrNotFound(
      momentId,
      userId,
    );
    if (
      existing.user_id !== userId &&
      !(await this.isTripManager(trip, userId))
    ) {
      throw new ForbiddenException({
        code: 'TRIP_MOMENT_DELETE_FORBIDDEN',
        message: 'Only the author or the trip manager can delete this memory',
      });
    }
    const moment = await this.prisma.tripMoment.delete({
      where: { id: momentId },
    });
    await this.attachments.removeFor(['trip_moment'], [momentId]);
    return moment;
  }

  // ------------------------------------------------------------------ rights on entries

  /** Whoever may delete the trip for everyone also manages other people's entries in it. */
  private isTripManager(trip: Trip, userId: number): Promise<boolean> {
    return this.access.deletableCheck(userId)(trip);
  }

  /** Everyone on the trip adds and edits expenses; deleting is for the author or the manager, car-access lock on top. */
  private async withExpenseRights<T extends TripExpense>(
    expenses: T[],
    trip: Trip,
    userId: number,
    carAccess: boolean,
  ): Promise<(T & { can_delete: boolean })[]> {
    const manager =
      expenses.some((e) => e.user_id !== userId) &&
      (await this.isTripManager(trip, userId));
    return expenses.map((e) => ({
      ...e,
      can_delete:
        (manager || e.user_id === userId) &&
        (carAccess ||
          (e.maintenance_record_id == null && e.document_id == null)),
    }));
  }

  /** A memory is edited by its author only; deleted by the author or the manager. */
  private async withMomentRights(
    moments: TripMoment[],
    trip: Trip,
    userId: number,
  ): Promise<TripMomentResult[]> {
    const manager =
      moments.some((m) => m.user_id !== userId) &&
      (await this.isTripManager(trip, userId));
    return moments.map((m) => ({
      ...m,
      can_edit: m.user_id === userId,
      can_delete: manager || m.user_id === userId,
    }));
  }

  // ------------------------------------------------------------------ repeated sends

  /**
   * Idempotent create for requests carrying a `client_id`: the existing row if the first send got through, also when
   * two sends race and this one hits the unique constraint (`create` must undo its own side effects before throwing).
   */
  private async createOnce<T>(
    clientId: string | undefined,
    find: () => Promise<T | null>,
    create: () => Promise<T>,
  ): Promise<T> {
    if (!clientId) return create();
    const sent = await find();
    if (sent) return sent;
    try {
      return await create();
    } catch (err) {
      const raced =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
          ? await find()
          : null;
      if (raced) return raced;
      throw err;
    }
  }

  /** What this user's earlier send with `clientId` produced, shaped like the original response. */
  private async findSentExpense(
    clientId: string,
    tripId: number,
    userId: number,
  ): Promise<(TripExpenseView & { merged_with?: MergedWith }) | null> {
    const key = { user_id_client_id: { user_id: userId, client_id: clientId } };
    const merge = await this.prisma.tripExpenseClientMerge.findUnique({
      where: key,
      include: { expense: true },
    });
    const expense =
      merge?.expense ??
      (await this.prisma.tripExpense.findUnique({ where: key }));
    if (!expense) return null;
    assertSentToTrip(expense.trip_id, tripId);
    const [view] = await this.vignettes.attach([expense]);
    return merge
      ? {
          ...view,
          merged_with: {
            by_user_name: merge.by_user_name,
            source: merge.source as MergedWith['source'],
          },
        }
      : view;
  }

  private async findSentMoment(
    clientId: string,
    tripId: number,
    userId: number,
  ): Promise<TripMoment | null> {
    const moment = await this.prisma.tripMoment.findUnique({
      where: { user_id_client_id: { user_id: userId, client_id: clientId } },
    });
    if (moment) assertSentToTrip(moment.trip_id, tripId);
    return moment;
  }

  // ------------------------------------------------------------------ photos & story

  /** Photos of the trip's memories (moments), in the order they happened. */
  async getPhotos(tripId: number, userId: number): Promise<TripPhotoDto[]> {
    await this.findTripOrNotFound(tripId, userId);
    return this.collectPhotos(tripId);
  }

  /** Input for the AI story: the trip, its car (no plate/VIN), expenses, moments and photos. */
  async getTripStoryContext(
    tripId: number,
    userId: number,
  ): Promise<TripStoryContext> {
    const trip = await this.findTripOrNotFound(tripId, userId);
    const [car, expenses, allMoments, photos] = await Promise.all([
      this.prisma.car.findUniqueOrThrow({
        where: { id: trip.car_id },
        // Deliberately no plate or VIN (same as the journal assistant).
        select: {
          make: true,
          model: true,
          variant: true,
          year: true,
          engine: true,
          fuel_type: true,
        },
      }),
      this.prisma.tripExpense.findMany({
        where: { trip_id: tripId },
        orderBy: [{ spent_at: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.tripMoment.findMany({
        where: { trip_id: tripId },
        orderBy: [{ happened_at: 'asc' }, { id: 'asc' }],
        include: {
          expense: {
            select: {
              category: true,
              description: true,
              amount: true,
              currency: true,
              location_name: true,
            },
          },
        },
      }),
      this.collectPhotos(tripId),
    ]);
    // A memory with no text, no rating and no photo is an empty shell (e.g. its photo upload failed): ignore it.
    const photoMomentIds = new Set(photos.map((p) => p.context_id));
    const moments = allMoments.filter(
      (m) => m.text.trim() || m.rating != null || photoMomentIds.has(m.id),
    );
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
      expenses: expenses.map((e) => ({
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
      moments: moments.map((m) => ({
        id: m.id,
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
      select: {
        id: true,
        expense_id: true,
        happened_at: true,
        text: true,
        location_name: true,
      },
    });
    const parents = new Map(moments.map((m) => [m.id, m]));

    const files = await this.prisma.uploadedFile.findMany({
      where: {
        status: 'UPLOADED',
        mime_type: { startsWith: 'image/' },
        context_type: 'trip_moment',
        context_id: { in: moments.map((m) => m.id) },
      },
    });
    const items = await Promise.all(
      files.map(async (f) => {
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
      }),
    );
    return items
      .sort(
        (a, b) =>
          a.photo.taken_at.getTime() - b.photo.taken_at.getTime() ||
          a.order - b.order,
      )
      .map((i) => i.photo);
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
    if (trip.end_date && day > startOfDayUtc(trip.end_date))
      data.end_date = new Date(day);
    if (day < startOfDayUtc(trip.start_date)) data.start_date = new Date(day);
    if (Object.keys(data).length)
      await this.prisma.trip.update({ where: { id: trip.id }, data });
  }

  /** 400 TRIP_MOMENT_INVALID_EXPENSE unless the expense belongs to the trip. */
  private async assertExpenseInTrip(
    expenseId: number,
    tripId: number,
  ): Promise<void> {
    const expense = await this.prisma.tripExpense.findUnique({
      where: { id: expenseId },
      select: { trip_id: true },
    });
    if (!expense || expense.trip_id !== tripId) {
      throw new BadRequestException({
        code: 'TRIP_MOMENT_INVALID_EXPENSE',
        message: 'The expense does not belong to this trip',
      });
    }
  }

  /** Not Found for both "missing" and "no access" so ids can't be probed (same as maintenance). */
  private async findTripOrNotFound(id: number, userId: number): Promise<Trip> {
    const trip = await this.prisma.trip.findUnique({ where: { id } });
    if (!trip) throw new NotFoundException('Trip not found');
    // Car access (as before) or an accepted trip share.
    if (!(await this.access.hasTripAccess(trip, userId)))
      throw new NotFoundException('Trip not found');
    return trip;
  }

  private async findExpenseOrNotFound(
    expenseId: number,
    userId: number,
  ): Promise<{ expense: TripExpense; trip: Trip }> {
    const expense = await this.prisma.tripExpense.findUnique({
      where: { id: expenseId },
    });
    if (!expense) throw new NotFoundException('Expense not found');
    try {
      return {
        expense,
        trip: await this.findTripOrNotFound(expense.trip_id, userId),
      };
    } catch {
      throw new NotFoundException('Expense not found');
    }
  }

  private async findMomentOrNotFound(
    momentId: number,
    userId: number,
  ): Promise<{ moment: TripMoment; trip: Trip }> {
    const moment = await this.prisma.tripMoment.findUnique({
      where: { id: momentId },
    });
    if (!moment) throw new NotFoundException('Moment not found');
    try {
      return {
        moment,
        trip: await this.findTripOrNotFound(moment.trip_id, userId),
      };
    } catch {
      throw new NotFoundException('Moment not found');
    }
  }

  /**
   * `amount` in `from` -> `to` (the trip currency) at the BNR rates in force on `at`, crossing via RON
   * (BNR publishes RON per unit). Same currency = rate 1. Never throws: when a rate is unavailable
   * the expense is saved unconverted (all three columns null).
   */
  private convert(
    amount: number,
    from: string,
    to: string,
    at: Date,
  ): Promise<TripConversion> {
    return this.fuelSync.convert(amount, from, to, at);
  }
}

function assertSentToTrip(actualTripId: number, tripId: number): void {
  if (actualTripId !== tripId) {
    throw new ConflictException({
      code: 'CLIENT_ID_CONFLICT',
      message: 'This client_id was already used on another trip',
    });
  }
}

function summarize(
  expenses: TripExpense[],
  momentCount: number,
): TripSummaryDto {
  const byCategory = new Map<
    TripExpenseCategory,
    { total: number; count: number }
  >();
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
      .map(([category, v]) => ({
        category,
        total: roundMoney(v.total),
        count: v.count,
      }))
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
  e: {
    description: string;
    amount: number;
    currency: string;
    spent_at: Date;
    fuel_liters: number | null;
    energy_kwh: number | null;
    mileage: number | null;
    notes: string | null;
  },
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

/** 400 for a shared-trip-only user touching something that lives in the car's Istoric / Documents. */
function noCarAccess(): BadRequestException {
  return new BadRequestException({
    code: 'TRIP_NO_CAR_ACCESS',
    message: "This needs access to the trip's car",
  });
}

function rejectNull(dto: object, fields: string[]): void {
  for (const f of fields) {
    if ((dto as Record<string, unknown>)[f] === null)
      throw new BadRequestException(`${f} must not be null`);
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
