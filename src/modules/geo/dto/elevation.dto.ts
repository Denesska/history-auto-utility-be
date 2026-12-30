import { ApiProperty } from '@nestjs/swagger';

export class ElevationResponseDto {
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'Metres above sea level (DEM, ~90 m grid); null when the lookup failed.',
  })
  elevation_m: number | null;

  @ApiProperty({ enum: ['dem'] })
  source: 'dem';
}
