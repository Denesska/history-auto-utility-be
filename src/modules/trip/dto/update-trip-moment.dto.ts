import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateTripMomentDto } from './create-trip-moment.dto';

export class UpdateTripMomentDto extends PartialType(
  OmitType(CreateTripMomentDto, ['client_id'] as const),
) {}
