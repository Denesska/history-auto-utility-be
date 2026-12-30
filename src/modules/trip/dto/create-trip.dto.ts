import {
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateTripDto {
  @IsInt()
  @ApiProperty({ example: 123 })
  readonly car_id: number;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @ApiProperty({ example: 'Vacanta Grecia 2026' })
  readonly name: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional({ example: 'Thessaloniki, Grecia' })
  readonly destination?: string;

  @IsDateString()
  @ApiProperty({ example: '2026-07-01' })
  readonly start_date: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-07-14' })
  readonly end_date?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/)
  @ApiPropertyOptional({
    example: 'RON',
    description: 'Report currency of the trip (default RON).',
  })
  readonly currency?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional({
    example: 5000,
    description: 'Budget in the trip currency.',
  })
  readonly budget?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({ example: 51000 })
  readonly start_mileage?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @ApiPropertyOptional({ example: 53100 })
  readonly end_mileage?: number;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  @ApiPropertyOptional()
  readonly notes?: string;
}
