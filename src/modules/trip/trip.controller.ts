import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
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
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequestWithUser } from '../auth/express-request.interface';
import { TripService } from './trip.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { UpdateTripDto } from './dto/update-trip.dto';
import { CreateTripExpenseDto } from './dto/create-trip-expense.dto';
import { UpdateTripExpenseDto } from './dto/update-trip-expense.dto';
import { CreateTripMomentDto } from './dto/create-trip-moment.dto';
import { UpdateTripMomentDto } from './dto/update-trip-moment.dto';
import {
  FinishTripDto,
  TripDetailDto,
  TripExpenseDto,
  TripHighlightDto,
  TripListItemDto,
  TripMomentDto,
  TripOverviewItemDto,
  TripPhotoDto,
} from './dto/trip.dto';

@ApiTags('trip')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Scope('personal')
@Feature('trips')
@Controller('trip')
export class TripController {
  constructor(private readonly tripService: TripService) {}

  @Get()
  @ApiOperation({
    summary:
      'All trips the user can open (own / shared cars except sold, plus accepted shared trips), newest start_date first',
  })
  @ApiResponse({ status: 200, type: [TripOverviewItemDto] })
  listAll(@Req() req: RequestWithUser) {
    return this.tripService.listAll(req.user.id);
  }

  @Get('car/:carId')
  @ApiOperation({
    summary:
      'Trips of a car (newest start_date first) with their expense summary',
  })
  @ApiResponse({ status: 200, type: [TripListItemDto] })
  list(
    @Req() req: RequestWithUser,
    @Param('carId', ParseIntPipe) carId: number,
  ) {
    return this.tripService.listByCar(carId, req.user.id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a trip' })
  @ApiResponse({ status: 201, type: TripListItemDto })
  create(@Req() req: RequestWithUser, @Body() dto: CreateTripDto) {
    return this.tripService.createTrip(dto, req.user.id);
  }

  @Post(':id/expense')
  @ApiOperation({
    summary:
      'Add an expense to a trip (converted to the trip currency on spent_at)',
  })
  @ApiResponse({
    status: 201,
    type: TripExpenseDto,
    description:
      'Created, or (merged_with set) merged into an entry another user already logged.',
  })
  @ApiResponse({
    status: 409,
    description:
      'code POSSIBLE_DUPLICATE: body { code, same_user, message, candidate: { kind, id, by_user_name, date, amount, currency, category_or_type, description, location_name } }. Resend with duplicate_resolution merge (+ merge_into) or separate; same_user=true only allows separate.',
  })
  @ApiResponse({
    status: 409,
    description:
      'code CLIENT_ID_CONFLICT: this client_id already created an entry on another trip.',
  })
  addExpense(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateTripExpenseDto,
  ) {
    return this.tripService.addExpense(id, dto, req.user.id);
  }

  @Put('expense/:expenseId')
  @ApiOperation({ summary: 'Update a trip expense' })
  @ApiResponse({ status: 200, type: TripExpenseDto })
  updateExpense(
    @Req() req: RequestWithUser,
    @Param('expenseId', ParseIntPipe) expenseId: number,
    @Body() dto: UpdateTripExpenseDto,
  ) {
    return this.tripService.updateExpense(expenseId, dto, req.user.id);
  }

  @Delete('expense/:expenseId')
  @ApiOperation({
    summary:
      'Delete a trip expense (and its receipt files); linked memories are kept as standalone',
  })
  @ApiResponse({ status: 200, type: TripExpenseDto })
  deleteExpense(
    @Req() req: RequestWithUser,
    @Param('expenseId', ParseIntPipe) expenseId: number,
  ) {
    return this.tripService.deleteExpense(expenseId, req.user.id);
  }

  @Post(':id/moment')
  @ApiOperation({
    summary: 'Add a moment (a note, optionally with photos) to a trip',
  })
  @ApiResponse({ status: 201, type: TripMomentDto })
  @ApiResponse({
    status: 409,
    description:
      'code CLIENT_ID_CONFLICT: this client_id already created an entry on another trip.',
  })
  addMoment(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateTripMomentDto,
  ) {
    return this.tripService.addMoment(id, dto, req.user.id);
  }

  @Put('moment/:momentId')
  @ApiOperation({ summary: 'Update a trip moment' })
  @ApiResponse({ status: 200, type: TripMomentDto })
  updateMoment(
    @Req() req: RequestWithUser,
    @Param('momentId', ParseIntPipe) momentId: number,
    @Body() dto: UpdateTripMomentDto,
  ) {
    return this.tripService.updateMoment(momentId, dto, req.user.id);
  }

  @Delete('moment/:momentId')
  @ApiOperation({ summary: 'Delete a trip moment (and its photos)' })
  @ApiResponse({ status: 200, type: TripMomentDto })
  deleteMoment(
    @Req() req: RequestWithUser,
    @Param('momentId', ParseIntPipe) momentId: number,
  ) {
    return this.tripService.deleteMoment(momentId, req.user.id);
  }

  @Post(':id/finish')
  @ApiOperation({
    summary:
      'Mark the trip finished (sets finished_at, end_date, optional end_mileage); unlocks the AI story',
  })
  @ApiResponse({ status: 201, type: TripDetailDto })
  @ApiResponse({
    status: 400,
    description: 'TRIP_INVALID_END_DATE / TRIP_INVALID_END_MILEAGE.',
  })
  finish(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FinishTripDto,
  ) {
    return this.tripService.finishTrip(id, dto, req.user.id);
  }

  @Post(':id/reopen')
  @ApiOperation({
    summary: 'Reopen a finished trip (clears finished_at, keeps end_date)',
  })
  @ApiResponse({ status: 201, type: TripDetailDto })
  reopen(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.tripService.reopenTrip(id, req.user.id);
  }

  @Get(':id/highlights')
  @ApiOperation({
    summary: 'Data-driven key-point suggestions for the story (no AI)',
  })
  @ApiResponse({ status: 200, type: [TripHighlightDto] })
  highlights(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.tripService.getHighlights(id, req.user.id);
  }

  @Get(':id/photos')
  @ApiOperation({ summary: 'All memory photos of the trip, oldest first' })
  @ApiResponse({ status: 200, type: [TripPhotoDto] })
  photos(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.tripService.getPhotos(id, req.user.id);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Trip with all expenses and moments (newest first) and summary',
  })
  @ApiResponse({ status: 200, type: TripDetailDto })
  @ApiResponse({ status: 404, description: 'Trip not found.' })
  get(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.tripService.getTrip(id, req.user.id);
  }

  @Put(':id')
  @ApiOperation({
    summary: 'Update a trip (a currency change re-converts all its expenses)',
  })
  @ApiResponse({ status: 200, type: TripListItemDto })
  update(
    @Req() req: RequestWithUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTripDto,
  ) {
    return this.tripService.updateTrip(id, dto, req.user.id);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a trip with its expenses and receipt files',
  })
  @ApiResponse({ status: 200, type: TripListItemDto })
  remove(@Req() req: RequestWithUser, @Param('id', ParseIntPipe) id: number) {
    return this.tripService.deleteTrip(id, req.user.id);
  }
}
