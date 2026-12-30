import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, Min } from 'class-validator';

export const DUPLICATE_KINDS = ['trip_expense', 'maintenance_record'] as const;
export const DUPLICATE_RESOLUTIONS = ['merge', 'separate'] as const;

/** Points at the entry somebody else already logged (the `candidate` of a 409 POSSIBLE_DUPLICATE). */
export class MergeIntoDto {
  @IsIn(DUPLICATE_KINDS)
  @ApiProperty({ enum: DUPLICATE_KINDS })
  readonly kind: (typeof DUPLICATE_KINDS)[number];

  @IsInt()
  @Min(1)
  @ApiProperty({ example: 42 })
  readonly id: number;
}

/** Response flag: the entry was folded into one another user had already logged; no new entry was created. */
export class MergedWithDto {
  @ApiProperty({ example: 'Maria Popescu' }) by_user_name: string;
  @ApiProperty({
    enum: ['istoric', 'trip'],
    description: 'Where the entry that absorbed it lives.',
  })
  source: 'istoric' | 'trip';
}

export const DUPLICATE_RESOLUTION_DESCRIPTION =
  'Answer to a 409 POSSIBLE_DUPLICATE: "merge" folds this entry into the candidate (merge_into), "separate" creates it normally and skips the duplicate check.';
