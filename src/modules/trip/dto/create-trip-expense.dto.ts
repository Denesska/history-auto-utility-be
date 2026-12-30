import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TripExpenseCategory } from '@prisma/client';
import { VIGNETTE_DURATION_KEYS } from '../../document/vignette-country.config';
import {
  DUPLICATE_RESOLUTIONS,
  DUPLICATE_RESOLUTION_DESCRIPTION,
  MergeIntoDto,
} from './duplicate.dto';

export const LOCATION_SOURCES = [
  'gps',
  'receipt',
  'manual',
  'search',
  'map',
  'live',
] as const;

/** The vignette a TOLLS expense bought; the backend keeps a ROV Document in step with it. */
export class TripExpenseVignetteDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z]{2}$/)
  @ApiProperty({
    example: 'HU',
    description: 'ISO-3166 alpha-2 country the vignette is valid in.',
  })
  readonly country_code: string;

  @IsIn(VIGNETTE_DURATION_KEYS)
  @ApiProperty({
    enum: VIGNETTE_DURATION_KEYS,
    example: 'days10',
    description:
      'Validity period; must be one the country sells (BG: weekend, days7, months1, months3, year1; HU: days1, days10, months1, year1; ...). RO: year1.',
  })
  readonly duration_key: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({
    example: '2026-07-02',
    description: "First valid day; defaults to the expense's spent_at day.",
  })
  readonly start_date?: string;
}

export class CreateTripExpenseDto {
  @IsEnum(TripExpenseCategory)
  @ApiProperty({ enum: TripExpenseCategory, example: 'FUEL' })
  readonly category: TripExpenseCategory;

  @IsDateString()
  @ApiProperty({ example: '2026-07-02T10:30:00Z' })
  readonly spent_at: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    example: true,
    default: true,
    description:
      'false = the time of day is unknown; the client then sends spent_at as the local date at 12:00.',
  })
  readonly spent_time_known?: boolean;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @ApiProperty({ example: 'Motorina OMV' })
  readonly description: string;

  @IsNumber()
  @IsPositive()
  @ApiProperty({ example: 250.5, description: 'Amount in `currency`.' })
  readonly amount: number;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/)
  @ApiProperty({ example: 'EUR' })
  readonly currency: string;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  @ApiPropertyOptional({ example: 42.3 })
  readonly fuel_liters?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional({
    example: 32.5,
    nullable: true,
    description: 'kWh delivered, for a charging session (FUEL category).',
  })
  readonly energy_kwh?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({
    example: 51000,
    nullable: true,
    description:
      "Odometer at the refuel (FUEL category); feeds the car's Istoric fuel log.",
  })
  readonly mileage?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({ example: 'Sofia' })
  readonly location_name?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z]{2}$/)
  @ApiPropertyOptional({ example: 'BG', description: 'ISO-3166 alpha-2.' })
  readonly country_code?: string;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  @ApiPropertyOptional({ example: 42.69 })
  readonly latitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  @ApiPropertyOptional({ example: 23.32 })
  readonly longitude?: number;

  @IsOptional()
  @IsIn(LOCATION_SOURCES)
  @ApiPropertyOptional({ enum: LOCATION_SOURCES })
  readonly location_source?: (typeof LOCATION_SOURCES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  @ApiPropertyOptional()
  readonly notes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => TripExpenseVignetteDto)
  @ApiPropertyOptional({
    type: TripExpenseVignetteDto,
    nullable: true,
    description:
      "Only with category TOLLS. Creates/updates the car's ROV document; null on update removes it.",
  })
  readonly vignette?: TripExpenseVignetteDto | null;

  @IsOptional()
  @IsIn(DUPLICATE_RESOLUTIONS)
  @ApiPropertyOptional({
    enum: DUPLICATE_RESOLUTIONS,
    description: DUPLICATE_RESOLUTION_DESCRIPTION,
  })
  readonly duplicate_resolution?: (typeof DUPLICATE_RESOLUTIONS)[number];

  @IsOptional()
  @ValidateNested()
  @Type(() => MergeIntoDto)
  @ApiPropertyOptional({
    type: MergeIntoDto,
    description:
      'With duplicate_resolution "merge": the candidate to merge into (from the 409 body).',
  })
  readonly merge_into?: MergeIntoDto;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  @IsUUID()
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Chosen by the app; repeating a create with the same value returns the existing expense. Not accepted on update.',
  })
  readonly client_id?: string;
}
