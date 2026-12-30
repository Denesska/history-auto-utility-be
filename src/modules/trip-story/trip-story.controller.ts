import {
  Body,
  Controller,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Scope } from '../../common/context/scope.decorator';
import { Feature } from '../../common/features/feature.decorator';
import { RequestWithUser } from '../auth/express-request.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  GenerateTripStoryDto,
  GenerateTripStoryResultDto,
  SaveTripStoryDto,
  SaveTripStoryResultDto,
} from './dto/trip-story.dto';
import { TripStoryService } from './trip-story.service';

@ApiTags('trip')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Scope('personal')
@Feature('trips')
@Controller('trip')
export class TripStoryController {
  constructor(private readonly service: TripStoryService) {}

  @Post(':id/story/generate')
  @ApiOperation({
    summary: 'AI draft of the trip story for the Jurnal (saves nothing)',
  })
  @ApiResponse({ status: 201, type: GenerateTripStoryResultDto })
  @ApiResponse({
    status: 400,
    description:
      'TRIP_NOT_FINISHED, TRIP_STORY_NOT_ENOUGH_CONTENT, or photo_ids not from this trip.',
  })
  @ApiResponse({
    status: 429,
    description:
      'JOURNAL_GENERATION_LIMIT / JOURNAL_GENERATION_RUNNING / AI budget.',
  })
  generate(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: GenerateTripStoryDto,
  ): Promise<GenerateTripStoryResultDto> {
    return this.service.generate(id, req.user.id, dto);
  }

  @Post(':id/story/save')
  @ApiOperation({
    summary:
      'Saves a (possibly edited) trip story as a draft Jurnal entry and links it to the trip',
  })
  @ApiResponse({ status: 201, type: SaveTripStoryResultDto })
  save(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveTripStoryDto,
  ): Promise<SaveTripStoryResultDto> {
    return this.service.save(id, req.user.id, dto);
  }
}
