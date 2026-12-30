import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateTripDto } from './create-trip.dto';

/** car_id is not changeable after creation. */
export class UpdateTripDto extends PartialType(
  OmitType(CreateTripDto, ['car_id'] as const),
) {}
