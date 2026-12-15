import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class ReverseGeocodeQueryDto {
    @ApiProperty({ minimum: -90, maximum: 90, example: 45.79 })
    @Type(() => Number)
    @IsNumber()
    @Min(-90)
    @Max(90)
    lat: number;

    @ApiProperty({ minimum: -180, maximum: 180, example: 24.15 })
    @Type(() => Number)
    @IsNumber()
    @Min(-180)
    @Max(180)
    lng: number;

    @ApiPropertyOptional({ description: 'User dropped a pin: skip coordinate rounding and resolve down to street/POI level' })
    @IsOptional()
    @Transform(({ value }) => value === true || value === 'true' || value === '1')
    @IsBoolean()
    precise?: boolean;
}
