import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateTripExpenseDto } from './create-trip-expense.dto';

export class UpdateTripExpenseDto extends PartialType(
  OmitType(CreateTripExpenseDto, ['client_id'] as const),
) {}
