import { IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, Length, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TripExpenseCategory } from '@prisma/client';

export const LOCATION_SOURCES = ['gps', 'receipt', 'manual', 'search', 'map'] as const;

export class CreateTripExpenseDto {
  @IsEnum(TripExpenseCategory)
  @ApiProperty({ enum: TripExpenseCategory, example: 'FUEL' })
  readonly category: TripExpenseCategory;

  @IsDateString()
  @ApiProperty({ example: '2026-07-02T10:30:00Z' })
  readonly spent_at: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ example: true, default: true, description: 'false = the time of day is unknown; the client then sends spent_at as the local date at 12:00.' })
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

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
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
  @ApiPropertyOptional({ example: 32.5, nullable: true, description: 'kWh delivered, for a charging session (FUEL category).' })
  readonly energy_kwh?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({ example: 51000, nullable: true, description: 'Odometer at the refuel (FUEL category); feeds the car\'s Istoric fuel log.' })
  readonly mileage?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({ example: 'Sofia' })
  readonly location_name?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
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
}
