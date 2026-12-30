import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Scope } from '../../common/context/scope.decorator';
import { SkipLegalConsent } from '../legal/skip-legal-consent.decorator';
import { AppUpdatesService } from './app-updates.service';
import { AppCheckDto, AppCheckResultDto } from './dto/app-update.dto';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard';

const { version } = JSON.parse(
  readFileSync(join(process.cwd(), 'package.json'), 'utf-8'),
) as { version: string };

@ApiTags('version')
@Controller('version')
export class AppVersionController {
  constructor(private readonly updates: AppUpdatesService) {}

  @Get()
  @ApiOperation({ summary: 'Get current backend version' })
  @ApiResponse({ status: 200, description: 'Returns the current app version' })
  getVersion(): { version: string } {
    return { version };
  }

  /**
   * Public on purpose: an outdated app must learn it is outdated even when signed out or when its
   * session no longer works. A valid token only adds "who", for the admin list and reminders.
   */
  @Post('check')
  @HttpCode(200)
  @UseGuards(OptionalJwtAuthGuard)
  @Scope('any', { allowNoOrg: true })
  @SkipLegalConsent()
  @ApiOperation({ summary: 'Whether the installed native app needs an update' })
  check(
    @Body() dto: AppCheckDto,
    @Req() req: { user?: { id: number } },
  ): Promise<AppCheckResultDto> {
    return this.updates.check(dto, req.user?.id);
  }
}
