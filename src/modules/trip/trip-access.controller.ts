import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Scope } from '../../common/context/scope.decorator';
import { Feature } from '../../common/features/feature.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestWithUser } from '../auth/express-request.interface';
import { TripAccessService } from './trip-access.service';
import { TripService } from './trip.service';
import {
  InviteTripUserDto,
  SharedTripDto,
  TripAccessDto,
} from './dto/trip-access.dto';

/**
 * Single-trip sharing. Registered BEFORE TripController in TripModule so `trip/shared` is not captured by `trip/:id`.
 */
@Scope('personal')
@Feature('trips')
@Controller('trip')
@ApiTags('trip-access')
@UseGuards(JwtAuthGuard)
@ApiCookieAuth()
export class TripAccessController {
  constructor(
    private readonly access: TripAccessService,
    private readonly trips: TripService,
  ) {}

  @Get('shared')
  @ApiOperation({
    summary:
      'Trips shared with the current user (accepted and pending), with summary like the list items',
  })
  @ApiResponse({ status: 200, type: [SharedTripDto] })
  shared(@Req() req: RequestWithUser) {
    return this.trips.getSharedTrips(req.user.id);
  }

  @Get(':id/access')
  @ApiOperation({
    summary:
      'Who has access to a trip: synthetic owner row first, then shared users (accepted + pending)',
  })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({ status: 200, type: [TripAccessDto] })
  list(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.access.getAccessList(id, req.user.id);
  }

  @Post(':id/access/invite')
  @ApiOperation({
    summary:
      'Share the trip with a registered user (trip creator or car owner only)',
  })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({ status: 201, type: TripAccessDto })
  @ApiResponse({
    status: 400,
    description:
      'TRIP_SHARE_SELF / TRIP_SHARE_ALREADY_INVITED / TRIP_SHARE_ALREADY_HAS_ACCESS.',
  })
  invite(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: InviteTripUserDto,
  ) {
    return this.access.invite(id, req.user.id, dto);
  }

  @Post(':id/access/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept a pending trip invitation' })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({ status: 200, type: TripAccessDto })
  accept(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.access.accept(id, req.user.id);
  }

  @Post(':id/access/decline')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Decline a pending trip invitation (deletes it, notifies nobody)',
  })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({ status: 204 })
  decline(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.access.decline(id, req.user.id);
  }

  @Delete(':id/access/leave')
  @HttpCode(204)
  @ApiOperation({ summary: 'Leave a trip shared with you' })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({ status: 204 })
  leave(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.access.leave(id, req.user.id);
  }

  @Post(':id/hide')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Remove the trip for me only: leaves a share and/or hides a trip reached through the car',
  })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({
    status: 200,
    schema: {
      properties: {
        hidden: { type: 'boolean' },
        left_share: { type: 'boolean' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'TRIP_HIDE_OWN - the caller can delete the trip.',
  })
  hide(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.access.hide(id, req.user.id);
  }

  @Delete(':id/hide')
  @HttpCode(204)
  @ApiOperation({ summary: 'Show a hidden trip again (undo)' })
  @ApiParam({ name: 'id', type: Number })
  @ApiResponse({ status: 204 })
  unhide(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.access.unhide(id, req.user.id);
  }

  @Delete(':id/access/:userId')
  @HttpCode(204)
  @ApiOperation({
    summary:
      'Remove a shared user or cancel a pending invite (trip creator or car owner only)',
  })
  @ApiParam({ name: 'id', type: Number })
  @ApiParam({ name: 'userId', type: Number })
  @ApiResponse({ status: 204 })
  remove(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('userId', ParseIntPipe) userId: number,
  ) {
    return this.access.remove(id, req.user.id, userId);
  }
}
