import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TripExpense } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DocumentService } from '../document/document.service';
import {
  VIGNETTE_DURATIONS,
  vignetteDuration,
  vignetteExpiryFor,
} from '../document/vignette-country.config';
import { TripExpenseVignetteDto } from './dto/create-trip-expense.dto';
import { TripExpenseVignetteInfoDto } from './dto/trip.dto';

export type TripExpenseView = TripExpense & {
  vignette: TripExpenseVignetteInfoDto | null;
};

const dayStart = (d: Date): Date =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** Keeps the ROV Document of a trip TOLLS expense (a vignette bought on the road) in step with the expense. */
@Injectable()
export class TripVignetteService {
  private readonly logger = new Logger(TripVignetteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentService,
  ) {}

  /** 400 unless the vignette's country sells that period. */
  validate(v: TripExpenseVignetteDto): void {
    if (!vignetteDuration(v.country_code, v.duration_key)) {
      throw new BadRequestException({
        code: 'TRIP_INVALID_VIGNETTE',
        message: `duration_key ${v.duration_key} is not offered for ${v.country_code} (supported: ${Object.keys(VIGNETTE_DURATIONS).join(', ')})`,
      });
    }
  }

  /** Creates the car's ROV document for the vignette; returns its id. */
  async create(
    carId: number,
    userId: number,
    v: TripExpenseVignetteDto,
    e: { amount: number; currency: string; spentAt: Date },
  ): Promise<number> {
    const doc = await this.documents.createDocument(
      { car_id: carId, ...this.fields(v, e) },
      userId,
    );
    return doc.id;
  }

  /** Rewrites the linked document from the vignette data (access is checked by the document service). */
  async update(
    documentId: number,
    userId: number,
    v: TripExpenseVignetteDto,
    e: { amount: number; currency: string; spentAt: Date },
  ): Promise<void> {
    await this.documents.updateDocument(documentId, this.fields(v, e), userId);
  }

  /** Price edits on the expense follow into the document's premium/currency. */
  async syncPrice(
    documentId: number,
    userId: number,
    e: { amount: number; currency: string },
  ): Promise<void> {
    await this.documents.updateDocument(
      documentId,
      { premium: e.amount, currency: e.currency },
      userId,
    );
  }

  /** Best effort: the expense is already gone/unlinked, a missing document must not fail the request. */
  async remove(documentId: number | null, userId: number): Promise<void> {
    if (documentId == null) return;
    try {
      await this.documents.deleteDocument(documentId, userId);
    } catch (err) {
      this.logger.warn(
        `Could not delete vignette document ${documentId}: ${(err as Error).message}`,
      );
    }
  }

  /** Adds the `vignette` block (read from the linked document) to each expense. */
  async attach(expenses: TripExpense[]): Promise<TripExpenseView[]> {
    const ids = expenses
      .map((e) => e.document_id)
      .filter((id): id is number => id != null);
    const docs = ids.length
      ? new Map(
          (
            await this.prisma.document.findMany({ where: { id: { in: ids } } })
          ).map((d) => [d.id, d]),
        )
      : new Map();
    return expenses.map((e) => {
      const d = e.document_id != null ? docs.get(e.document_id) : undefined;
      if (!d?.issue_date || !d.expiry_date) return { ...e, vignette: null };
      const country = d.country || 'RO';
      const key =
        (VIGNETTE_DURATIONS[country] ?? []).find(
          (x) =>
            isoDay(vignetteExpiryFor(d.issue_date!, x)) ===
            isoDay(d.expiry_date!),
        )?.key ?? null;
      return {
        ...e,
        vignette: {
          country_code: country,
          duration_key: key,
          start_date: d.issue_date,
          expiry_date: d.expiry_date,
        },
      };
    });
  }

  private fields(
    v: TripExpenseVignetteDto,
    e: { amount: number; currency: string; spentAt: Date },
  ) {
    const start = dayStart(v.start_date ? new Date(v.start_date) : e.spentAt);
    const expiry = vignetteExpiryFor(
      start,
      vignetteDuration(v.country_code, v.duration_key)!,
    );
    return {
      document_type: 'ROV',
      country: v.country_code,
      issue_date: isoDay(start),
      expiry_date: isoDay(expiry),
      premium: e.amount,
      currency: e.currency,
    };
  }
}
