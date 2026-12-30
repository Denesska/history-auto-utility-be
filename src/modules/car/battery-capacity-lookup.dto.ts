import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class BatteryCapacityLookupRequestDto {
  @ApiProperty({ example: 'BMW' })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  make: string;

  @ApiProperty({ example: 'i3' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  model: string;

  @ApiProperty({ example: 2016, required: false })
  @Type(() => Number)
  @IsInt()
  @Min(1990)
  @Max(2100)
  @IsOptional()
  year?: number;

  @ApiProperty({ example: '94 Ah', required: false })
  @IsString()
  @MaxLength(120)
  @IsOptional()
  variant?: string;
}

export class BatteryCapacityOptionDto {
  @ApiProperty({ example: 'i3 (60 Ah)' })
  label: string;

  @ApiProperty({ example: 18.8 })
  usable_kwh: number;

  @ApiProperty({ example: 21.6, nullable: true })
  gross_kwh: number | null;

  @ApiProperty({ example: '2013-2016', nullable: true })
  years: string | null;
}

export class BatteryCapacityLookupResultDto {
  @ApiProperty({ type: [BatteryCapacityOptionDto] })
  options: BatteryCapacityOptionDto[];

  @ApiProperty({
    description:
      'True only when exactly one option plausibly matches make/model/year(/variant)',
  })
  confident: boolean;

  @ApiProperty({
    type: [String],
    description: 'Source URLs from the search grounding, max 5',
  })
  sources: string[];
}
