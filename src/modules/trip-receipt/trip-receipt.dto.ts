import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TRIP_RECEIPT_CATEGORIES } from './trip-receipt.types';

/** Suggestion only (nothing is saved); the user reviews it before creating the expense. */
export class TripReceiptExtractionResultDto {
  @ApiProperty({
    description: 'False when the file is not a readable receipt/bill.',
  })
  detected: boolean;

  @ApiProperty({ enum: TRIP_RECEIPT_CATEGORIES, nullable: true })
  category: string | null;

  @ApiProperty({
    nullable: true,
    example: '2026-08-14',
    description: 'YYYY-MM-DD',
  })
  date: string | null;

  @ApiProperty({ nullable: true, example: '19:45', description: 'HH:mm' })
  time: string | null;

  @ApiProperty({ nullable: true })
  merchant_name: string | null;

  @ApiProperty({
    nullable: true,
    description: 'Short human title in the requested language.',
  })
  description: string | null;

  @ApiProperty({
    nullable: true,
    description:
      'Grand total paid (incl. VAT and tip if shown); always > 0 when set.',
  })
  amount: number | null;

  @ApiProperty({
    nullable: true,
    example: 'EUR',
    description:
      'ISO 4217; falls back to the country currency when not printed.',
  })
  currency: string | null;

  @ApiProperty({ nullable: true })
  fuel_liters: number | null;

  @ApiProperty({ nullable: true })
  city: string | null;

  @ApiProperty({
    nullable: true,
    example: 'IT',
    description: 'ISO 3166-1 alpha-2',
  })
  country_code: string | null;

  @ApiProperty({
    nullable: true,
    example: 'Rome, Italy',
    description: '"City, Country" (or just the city).',
  })
  location_name: string | null;

  @ApiProperty({ description: '0..1' })
  confidence: number;

  @ApiProperty({ type: [String] })
  warnings: string[];
}

export class TripReceiptExtractionRequestDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  file: any;

  @ApiPropertyOptional({ enum: ['ro', 'en', 'ru'], default: 'ro' })
  lang?: string;

  @ApiPropertyOptional({
    example: 'EUR',
    description:
      "Currency of the user's current location; only a tie-breaker hint.",
  })
  currency_hint?: string;
}
