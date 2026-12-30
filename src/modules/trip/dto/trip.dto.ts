import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, Min } from 'class-validator';
import { TripExpenseCategory } from '@prisma/client';
import { MergedWithDto } from './duplicate.dto';

export class TripCategorySummaryDto {
  @ApiProperty({ enum: TripExpenseCategory }) category: TripExpenseCategory;
  @ApiProperty({ description: 'In trip currency.' }) total: number;
  @ApiProperty() count: number;
}

export class TripDaySummaryDto {
  @ApiProperty({ example: '2026-07-02' }) date: string;
  @ApiProperty({ description: 'In trip currency.' }) total: number;
}

export class TripSummaryDto {
  @ApiProperty({
    description:
      'Sum of amount_trip, in trip currency (unconverted expenses excluded).',
  })
  total: number;
  @ApiProperty() expense_count: number;
  @ApiProperty({
    description: 'Expenses without amount_trip (conversion unavailable).',
  })
  unconverted_count: number;
  @ApiProperty({
    type: [TripCategorySummaryDto],
    description: 'Descending by total.',
  })
  by_category: TripCategorySummaryDto[];
  @ApiProperty({ type: [TripDaySummaryDto], description: 'Ascending by date.' })
  by_day: TripDaySummaryDto[];
  @ApiPropertyOptional({ nullable: true }) first_expense_at: Date | null;
  @ApiPropertyOptional({ nullable: true }) last_expense_at: Date | null;
  @ApiProperty() moment_count: number;
}

export class TripExpenseVignetteInfoDto {
  @ApiProperty({ example: 'HU' }) country_code: string;
  @ApiPropertyOptional({
    nullable: true,
    example: 'days10',
    description:
      "null when the document's dates no longer match any standard period.",
  })
  duration_key: string | null;
  @ApiProperty({ description: "First valid day (the document's issue date)." })
  start_date: Date;
  @ApiProperty({ description: "Last valid day (the document's expiry date)." })
  expiry_date: Date;
}

export class TripExpenseDto {
  @ApiProperty() id: number;
  @ApiProperty() trip_id: number;
  @ApiProperty() user_id: number;
  @ApiProperty({ enum: TripExpenseCategory }) category: TripExpenseCategory;
  @ApiProperty() spent_at: Date;
  @ApiProperty({ description: 'false = only the date is known.' })
  spent_time_known: boolean;
  @ApiProperty() description: string;
  @ApiProperty() amount: number;
  @ApiProperty() currency: string;
  @ApiPropertyOptional({ nullable: true }) amount_trip: number | null;
  @ApiPropertyOptional({ nullable: true }) exchange_rate: number | null;
  @ApiPropertyOptional({ nullable: true }) exchange_rate_date: Date | null;
  @ApiPropertyOptional({ nullable: true }) fuel_liters: number | null;
  @ApiPropertyOptional({ nullable: true }) energy_kwh: number | null;
  @ApiPropertyOptional({ nullable: true }) mileage: number | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'The Istoric refuel (ALIMENTARE record) this FUEL expense is linked to.',
  })
  maintenance_record_id: number | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'The vignette (ROV) document this TOLLS expense created.',
  })
  document_id: number | null;
  @ApiPropertyOptional({
    type: TripExpenseVignetteInfoDto,
    nullable: true,
    description:
      'Vignette details read from the linked document; null when there is none.',
  })
  vignette: TripExpenseVignetteInfoDto | null;
  @ApiPropertyOptional({ nullable: true }) location_name: string | null;
  @ApiPropertyOptional({ nullable: true }) country_code: string | null;
  @ApiPropertyOptional({ nullable: true }) latitude: number | null;
  @ApiPropertyOptional({ nullable: true }) longitude: number | null;
  @ApiPropertyOptional({ nullable: true }) location_source: string | null;
  @ApiPropertyOptional({ nullable: true }) notes: string | null;
  @ApiProperty() created_at: Date;
  @ApiProperty() updated_at: Date;
  @ApiPropertyOptional({
    type: MergedWithDto,
    description:
      'Only on create: this expense was merged into one another user already logged (no new expense was created).',
  })
  merged_with?: MergedWithDto;
  @ApiPropertyOptional({
    nullable: true,
    description: 'UUID sent by the app on create.',
  })
  client_id: string | null;
  @ApiProperty({
    description:
      'Caller may delete it: its author or the trip manager, subject to the car-access lock.',
  })
  can_delete: boolean;
}

export class TripMomentDto {
  @ApiProperty() id: number;
  @ApiProperty() trip_id: number;
  @ApiProperty() user_id: number;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Expense this memory is attached to; null = standalone.',
  })
  expense_id: number | null;
  @ApiProperty() happened_at: Date;
  @ApiProperty({ description: 'false = only the date is known.' })
  happened_time_known: boolean;
  @ApiProperty({
    description: 'May be an empty string when the memory is only a rating.',
  })
  text: string;
  @ApiPropertyOptional({ nullable: true, description: '1..5 stars.' }) rating:
    number | null;
  @ApiPropertyOptional({ nullable: true }) location_name: string | null;
  @ApiPropertyOptional({ nullable: true }) country_code: string | null;
  @ApiPropertyOptional({ nullable: true }) latitude: number | null;
  @ApiPropertyOptional({ nullable: true }) longitude: number | null;
  @ApiPropertyOptional({ nullable: true }) location_source: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Metres above sea level (Live snapshot).',
  })
  altitude_m: number | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'km/h at the moment (Live snapshot).',
  })
  speed_kmh: number | null;
  @ApiProperty() created_at: Date;
  @ApiProperty() updated_at: Date;
  @ApiPropertyOptional({
    nullable: true,
    description: 'UUID sent by the app on create.',
  })
  client_id: string | null;
  @ApiProperty({ description: 'Caller is the author.' }) can_edit: boolean;
  @ApiProperty({ description: 'Caller is the author or the trip manager.' })
  can_delete: boolean;
}

export class TripPhotoDto {
  @ApiProperty({ description: 'UploadedFile id.' }) id: number;
  @ApiProperty({ description: 'Signed read URL.' }) url: string;
  @ApiProperty({
    description:
      'Signed URL of the 480 px thumbnail; the original URL until the thumbnail exists.',
  })
  thumb_url: string;
  @ApiProperty({ enum: ['trip_moment'] }) context_type: string;
  @ApiProperty({ description: 'Moment id.' }) context_id: number;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Expense the moment is attached to.',
  })
  expense_id: number | null;
  @ApiProperty({ description: 'spent_at / happened_at of the parent.' })
  taken_at: Date;
  @ApiPropertyOptional({
    nullable: true,
    description: 'First 80 chars of the moment text.',
  })
  caption: string | null;
  @ApiPropertyOptional({ nullable: true }) location_name: string | null;
}

export class TripListItemDto {
  @ApiProperty() id: number;
  @ApiProperty() car_id: number;
  @ApiProperty() user_id: number;
  @ApiProperty() name: string;
  @ApiPropertyOptional({ nullable: true }) destination: string | null;
  @ApiProperty() start_date: Date;
  @ApiPropertyOptional({ nullable: true }) end_date: Date | null;
  @ApiProperty() currency: string;
  @ApiPropertyOptional({ nullable: true }) budget: number | null;
  @ApiPropertyOptional({ nullable: true }) start_mileage: number | null;
  @ApiPropertyOptional({ nullable: true }) end_mileage: number | null;
  @ApiPropertyOptional({ nullable: true }) notes: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Set when the trip was finished; null = still open.',
  })
  finished_at: Date | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Jurnal entry written from this trip.',
  })
  journal_entry_id: number | null;
  @ApiProperty() created_at: Date;
  @ApiProperty() updated_at: Date;
  @ApiProperty({ type: TripSummaryDto }) summary: TripSummaryDto;
  @ApiProperty({
    description:
      'Caller may delete the trip for everyone; otherwise they can only remove it for themselves.',
  })
  can_delete: boolean;
}

export class TripOverviewItemDto extends TripListItemDto {
  @ApiProperty({
    description:
      "The user's nickname of the trip's car, else make + model (no plate).",
  })
  car_label: string;
  @ApiProperty({
    description:
      'false = only the trip itself was shared, the user has no access to its car.',
  })
  car_access: boolean;
}

export class TripDetailDto extends TripListItemDto {
  @ApiProperty({
    type: [TripExpenseDto],
    description: 'Descending by spent_at.',
  })
  expenses: TripExpenseDto[];
  @ApiProperty({
    type: [TripMomentDto],
    description: 'Descending by happened_at.',
  })
  moments: TripMomentDto[];
  @ApiProperty({
    enum: ['car', 'shared'],
    description:
      'How the caller reaches the trip: via the car, or only because the trip was shared with them.',
  })
  access: 'car' | 'shared';
  @ApiProperty({
    description:
      'Caller is the trip creator or the car owner and may manage sharing.',
  })
  can_share: boolean;
  @ApiProperty({
    description:
      'Caller has access to the car; false = no vignette document, FUEL expenses stay plain (no Istoric record).',
  })
  car_access: boolean;
  @ApiProperty({
    enum: ['open', 'unpublished'],
    nullable: true,
    description:
      "Linked Journal entry: whether the caller can open it; unpublished = someone else's draft. null = none.",
  })
  journal_entry_state: 'open' | 'unpublished' | null;
  @ApiProperty({
    description:
      'false = the linked entry was written by someone else, so the caller may not replace it.',
  })
  journal_entry_is_author: boolean;
}

export class TripHighlightDto {
  @ApiProperty({
    example: 'best_rated',
    description: 'Stable id (one per kind).',
  })
  id: string;
  @ApiProperty({
    enum: [
      'countries',
      'distance',
      'days',
      'nights',
      'best_rated',
      'worst_rated',
      'priciest',
      'top_category',
      'busiest_day',
      'moments',
      'over_budget',
      'under_budget',
    ],
  })
  key: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Values for the frontend to localize; shape depends on key.',
  })
  params: Record<string, unknown>;
}

export class FinishTripDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    example: '2026-07-14',
    description: 'Default today; must be on/after start_date.',
  })
  readonly end_date?: string;

  // App versions up to 0.6.4 send the typed text ("53100", or "" once cleared).
  @Transform(({ value }) =>
    typeof value !== 'string'
      ? value
      : value.trim() === ''
        ? null
        : Number(value),
  )
  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({
    example: 53100,
    description: 'Must be >= start_mileage when that is set.',
  })
  readonly end_mileage?: number;
}
