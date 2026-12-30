import { Controller, Get, Headers, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Scope } from '../../common/context/scope.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GeoService } from './geo.service';
import { ReverseGeocodeQueryDto } from './dto/reverse-geocode-query.dto';
import {
  SearchPlacesQueryDto,
  SearchPlacesResponseDto,
} from './dto/search-places.dto';
import { ElevationResponseDto } from './dto/elevation.dto';
import { ReverseGeocodeResponseDto } from './dto/reverse-geocode-response.dto';

@ApiTags('geo')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Scope('any')
@Controller('geo')
export class GeoController {
  constructor(private readonly geoService: GeoService) {}

  @Get('reverse')
  @ApiOperation({
    summary:
      'Reverse-geocode a GPS position into a place name, country and local currency',
  })
  @ApiResponse({ status: 200, type: ReverseGeocodeResponseDto })
  reverse(
    @Query() query: ReverseGeocodeQueryDto,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<ReverseGeocodeResponseDto> {
    return this.geoService.reverse(
      query.lat,
      query.lng,
      acceptLanguage,
      query.precise === true,
    );
  }

  @Get('search')
  @ApiOperation({
    summary:
      'Search places (OpenStreetMap data via Photon) for search-as-you-type',
  })
  @ApiResponse({ status: 200, type: SearchPlacesResponseDto })
  search(
    @Query() query: SearchPlacesQueryDto,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<SearchPlacesResponseDto> {
    return this.geoService.search(
      query.q,
      query.lat,
      query.lng,
      query.lang ?? acceptLanguage,
    );
  }

  @Get('elevation')
  @ApiOperation({
    summary:
      'Ground elevation (metres above sea level) at a position, from a digital elevation model',
  })
  @ApiResponse({ status: 200, type: ElevationResponseDto })
  elevation(
    @Query() query: ReverseGeocodeQueryDto,
  ): Promise<ElevationResponseDto> {
    return this.geoService.elevation(query.lat, query.lng);
  }
}
