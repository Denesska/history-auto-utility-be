import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class SearchPlacesQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 120, example: 'Petrom Sibiu' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  q: string;

  @ApiPropertyOptional({
    minimum: -90,
    maximum: 90,
    description: 'Bias results near this latitude',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({
    minimum: -180,
    maximum: 180,
    description: 'Bias results near this longitude',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;

  @ApiPropertyOptional({
    example: 'en',
    description: 'Language tag; falls back to Accept-Language',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/)
  lang?: string;
}

export class PlaceResultDto {
  @ApiProperty({ example: 'N123456' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({
    description: 'One-line description: name, street no, city, country',
  })
  label: string;
  @ApiProperty({ nullable: true, type: String, example: 'fuel' }) kind:
    string | null;
  @ApiProperty() lat: number;
  @ApiProperty() lng: number;
  @ApiProperty({ nullable: true, type: String }) city: string | null;
  @ApiProperty({ nullable: true, type: String }) country: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'RO' }) country_code:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: 'RON' }) currency:
    string | null;
}

export class SearchPlacesResponseDto {
  @ApiProperty({ type: [PlaceResultDto] })
  results: PlaceResultDto[];
}
