import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Scope } from '../../common/context/scope.decorator';
import { AdminGuard } from '../admin/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AppUpdatesService } from './app-updates.service';
import {
  AdminAppUpdatesDto,
  AppReleaseDto,
  RemindResultDto,
  RemindUpdateDto,
  UpdateAppReleaseDto,
} from './dto/app-update.dto';

@ApiTags('admin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Scope('personal')
@Controller('admin/app-updates')
export class AdminAppUpdatesController {
  constructor(private readonly updates: AppUpdatesService) {}

  @Get()
  @ApiOperation({
    summary: 'Published app versions and the users who have not updated',
  })
  overview(): Promise<AdminAppUpdatesDto> {
    return this.updates.overview();
  }

  @Put('releases/:platform')
  @ApiOperation({
    summary:
      'Set the latest published and minimum supported app version of a platform',
  })
  saveRelease(
    @Param('platform') platform: string,
    @Body() dto: UpdateAppReleaseDto,
  ): Promise<AppReleaseDto> {
    return this.updates.saveRelease(platform, dto);
  }

  @Post('remind')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Show the update screen again and push a notification to one or all outdated users',
  })
  remind(@Body() dto: RemindUpdateDto): Promise<RemindResultDto> {
    return this.updates.remind(dto);
  }
}
