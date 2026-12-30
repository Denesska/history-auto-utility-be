import { ApiProperty } from '@nestjs/swagger';

export class ReverseGeocodeResponseDto {
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Sibiu, Romania',
    description: 'City/town/village + country',
  })
  location_name: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Sibiu' })
  city: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Sibiu County' })
  region: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Romania' })
  country: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'RO',
    description: 'ISO 3166-1 alpha-2, upper case',
  })
  country_code: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'RON',
    description: 'ISO 4217 currency of the country',
  })
  currency: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Petrom',
    description: 'POI / street name at the point, if any',
  })
  name: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Full human-readable address (Nominatim display_name)',
  })
  label: string | null;
}
