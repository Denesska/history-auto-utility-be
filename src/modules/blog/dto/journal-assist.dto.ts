import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BlogCategory } from '../enum/blog-category.enum';
import { VehicleEntryCategory } from '../enum/vehicle-entry-category.enum';

export const JOURNAL_AI_ACTIONS = ['correct', 'layout', 'generate'] as const;
export type JournalAiAction = (typeof JOURNAL_AI_ACTIONS)[number];

export class JournalAssistDto {
  @ApiProperty({
    enum: JOURNAL_AI_ACTIONS,
    isArray: true,
    description: '"generate" is vehicle entries only and includes the others',
  })
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(JOURNAL_AI_ACTIONS, { each: true })
  actions: JournalAiAction[];

  @ApiProperty({ enum: BlogCategory })
  @IsEnum(BlogCategory)
  category: BlogCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ description: 'Tiptap JSON document' })
  @IsOptional()
  @IsObject()
  content_json?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: [String],
    description: 'The entry gallery, including the cover',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  images?: string[];

  @ApiPropertyOptional({
    description: 'Shown above the text, so it is never placed inside it',
  })
  @IsOptional()
  @IsString()
  cover?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  car_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  series_id?: number;

  @ApiPropertyOptional({
    description: 'The entry being edited, so it is not used as its own history',
  })
  @IsOptional()
  @IsInt()
  entry_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  date?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  km?: number;

  @ApiPropertyOptional({ enum: VehicleEntryCategory })
  @IsOptional()
  @IsEnum(VehicleEntryCategory)
  vehicle_category?: VehicleEntryCategory;

  @ApiPropertyOptional({
    example: 'ro',
    description: 'App language, used when the notes are too short to tell',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  lang?: string;
}

export class JournalTextChangeDto {
  @ApiProperty() before: string;
  @ApiProperty() after: string;
}

export class JournalQuotaDto {
  @ApiProperty() daily_limit: number;
  @ApiProperty() daily_used: number;
  @ApiProperty() weekly_limit: number;
  @ApiProperty() weekly_used: number;
  @ApiProperty({ description: 'Generations still available right now' })
  remaining: number;
  @ApiProperty({ enum: ['daily', 'weekly'], nullable: true }) limited_by:
    'daily' | 'weekly' | null;
  @ApiProperty({ nullable: true }) retry_at: string | null;
}

export class JournalAssistResultDto {
  @ApiProperty() title: string;
  @ApiProperty() content_json: Record<string, unknown>;
  @ApiProperty({
    type: [JournalTextChangeDto],
    description: 'Spelling/grammar fixes made',
  })
  changes: JournalTextChangeDto[];
  @ApiProperty({ type: [String], nullable: true }) tags: string[] | null;
  @ApiProperty({ enum: VehicleEntryCategory, nullable: true })
  vehicle_category: VehicleEntryCategory | null;
  @ApiProperty({
    type: [Number],
    description: 'Earlier entries the generated text links to',
  })
  linked_entry_ids: number[];
  @ApiProperty({ type: JournalQuotaDto }) quota: JournalQuotaDto;
}
