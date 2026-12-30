import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LOCATION_SOURCES } from './create-trip-expense.dto';

export class CreateTripMomentDto {
  @IsDateString()
  @ApiProperty({ example: '2026-07-02T18:30:00Z' })
  readonly happened_at: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    example: true,
    default: true,
    description:
      'false = the time of day is unknown; the client then sends happened_at as the local date at 12:00.',
  })
  readonly happened_time_known?: boolean;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(2000)
  @ApiPropertyOptional({
    example: 'Apus de soare pe faleza.',
    nullable: true,
    description:
      'Optional: a memory can be just a photo (uploaded afterwards).',
  })
  readonly text?: string | null;

  @IsOptional()
  @IsInt()
  @ApiPropertyOptional({
    example: 123,
    nullable: true,
    description:
      'Expense of the same trip this memory is about; null = standalone.',
  })
  readonly expense_id?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  @ApiPropertyOptional({
    example: 4,
    nullable: true,
    description: '1..5 stars.',
  })
  readonly rating?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({ example: 'Thessaloniki' })
  readonly location_name?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z]{2}$/)
  @ApiPropertyOptional({ example: 'GR', description: 'ISO-3166 alpha-2.' })
  readonly country_code?: string;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  @ApiPropertyOptional({ example: 40.64 })
  readonly latitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  @ApiPropertyOptional({ example: 22.94 })
  readonly longitude?: number;

  @IsOptional()
  @IsIn(LOCATION_SOURCES)
  @ApiPropertyOptional({ enum: LOCATION_SOURCES })
  readonly location_source?: (typeof LOCATION_SOURCES)[number];

  @IsOptional()
  @IsNumber()
  @Min(-500)
  @Max(9000)
  @ApiPropertyOptional({
    example: 312.5,
    nullable: true,
    description: 'Metres above sea level at the moment (Live snapshot).',
  })
  readonly altitude_m?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(400)
  @ApiPropertyOptional({
    example: 87.3,
    nullable: true,
    description: 'Speed in km/h at the moment (Live snapshot).',
  })
  readonly speed_kmh?: number | null;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  @IsUUID()
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Chosen by the app; repeating a create with the same value returns the existing memory. Not accepted on update.',
  })
  readonly client_id?: string;
}
