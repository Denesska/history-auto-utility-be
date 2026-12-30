import { Scope } from '../../common/context/scope.decorator';
import { Feature } from '../../common/features/feature.decorator';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CarMaintenanceSettingsService } from './car-maintenance-settings.service';
import { MaintenanceSettingDto } from './dto/maintenance-setting.dto';
import { UpdateMaintenanceSettingDto } from './dto/update-maintenance-setting.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestWithUser } from '../auth/express-request.interface';
import { PlanItemKey } from '@prisma/client';

@ApiTags('car-maintenance-settings')
@UseGuards(JwtAuthGuard)
@ApiCookieAuth()
@Scope('personal', 'business')
@Feature('maintenance')
@Controller('car/:carId/maintenance-settings')
export class CarMaintenanceSettingsController {
  constructor(private readonly service: CarMaintenanceSettingsService) {}

  @Get()
  @ApiOperation({
    summary:
      "Get this user's maintenance tracking settings for one of their maintenance profiles on a car, merged with the global defaults",
  })
  @ApiQuery({ name: 'profileId', type: Number })
  @ApiResponse({ status: 200, type: [MaintenanceSettingDto] })
  async getSettings(
    @Param('carId', ParseIntPipe) carId: number,
    @Query('profileId', ParseIntPipe) profileId: number,
    @Req() req: RequestWithUser,
  ): Promise<MaintenanceSettingDto[]> {
    return this.service.getSettings(carId, req.user.id, profileId);
  }

  @Put(':item')
  @ApiOperation({
    summary:
      "Update this user's tracked flag and/or custom interval for one Plan item, within one maintenance profile, on a car",
  })
  @ApiQuery({ name: 'profileId', type: Number })
  @ApiResponse({ status: 200, type: MaintenanceSettingDto })
  async setSetting(
    @Param('carId', ParseIntPipe) carId: number,
    @Param('item', new ParseEnumPipe(PlanItemKey)) item: PlanItemKey,
    @Query('profileId', ParseIntPipe) profileId: number,
    @Body() dto: UpdateMaintenanceSettingDto,
    @Req() req: RequestWithUser,
  ): Promise<MaintenanceSettingDto> {
    return this.service.setSetting(carId, req.user.id, profileId, item, dto);
  }
}
