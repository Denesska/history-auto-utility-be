import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BMW_IMPORT_MAX_ROWS } from '../import/bmw-charging.parser';

const FIELDS = ['energy_kwh', 'cost'] as const;

export class BmwChargingCommitRowDto {
  @IsDateString()
  @ApiProperty({
    example: '2026-12-09T19:08:00.000Z',
    description: 'Plug-in time (ISO)',
  })
  readonly service_date: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({ nullable: true, example: 129636 })
  readonly mileage?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional({ nullable: true, example: 16 })
  readonly energy_kwh?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional({
    nullable: true,
    example: 19,
    description: 'null = stored as 0 with "cost" in missing_fields',
  })
  readonly cost?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  @ApiPropertyOptional({
    nullable: true,
    example: 0.14,
    description: 'Battery level at plug-in (0..1)',
  })
  readonly soc_start?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  @ApiPropertyOptional({
    nullable: true,
    example: 1,
    description: 'Battery level at unplug (0..1)',
  })
  readonly soc_end?: number | null;

  @IsString()
  @ApiProperty({ example: 'RON' })
  readonly currency: string;

  @IsString()
  @ApiProperty({ example: 'Strada Nucului' })
  readonly description: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ nullable: true })
  readonly notes?: string | null;

  @IsArray()
  @IsIn(FIELDS, { each: true })
  @ApiProperty({ enum: FIELDS, isArray: true })
  readonly estimated_fields: Array<'energy_kwh' | 'cost'>;

  @IsArray()
  @IsIn(FIELDS, { each: true })
  @ApiProperty({ enum: FIELDS, isArray: true })
  readonly missing_fields: Array<'energy_kwh' | 'cost'>;
}

export class BmwChargingCommitDto {
  @IsInt()
  @ApiProperty({ example: 123 })
  readonly car_id: number;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    example: false,
    description:
      'Mark every created record as a company expense (default false)',
  })
  readonly is_company_expense?: boolean;

  @IsArray()
  @ArrayMaxSize(BMW_IMPORT_MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => BmwChargingCommitRowDto)
  @ApiProperty({ type: [BmwChargingCommitRowDto] })
  readonly rows: BmwChargingCommitRowDto[];
}

export class BmwChargingCommitResultDto {
  @ApiProperty() readonly created: number;
  @ApiProperty() readonly skipped_duplicates: number;
}
