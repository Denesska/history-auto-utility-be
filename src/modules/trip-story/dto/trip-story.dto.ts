import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { JournalQuotaDto } from '../../blog/dto/journal-assist.dto';

export const STORY_TONES = ['funny', 'warm', 'short'] as const;
export type StoryTone = (typeof STORY_TONES)[number];
export const STORY_LANGS = ['ro', 'en', 'ru'] as const;
export type StoryLang = (typeof STORY_LANGS)[number];
export const STORY_BLOCK_TYPES = [
  'paragraph',
  'heading',
  'quote',
  'list',
  'photos',
] as const;

export const MAX_STORY_PHOTOS = 12;
export const MAX_STORY_BLOCKS = 60;
export const MAX_STORY_TEXT = 4000;
export const MAX_KEY_POINTS = 12;

export class GenerateTripStoryDto {
  @ApiProperty({ enum: STORY_TONES })
  @IsIn(STORY_TONES)
  tone: StoryTone;

  @ApiProperty({ enum: STORY_LANGS })
  @IsIn(STORY_LANGS)
  lang: StoryLang;

  @ApiPropertyOptional({
    type: [Number],
    description:
      'UploadedFile ids from the trip photos list shown to the AI (max 12)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_STORY_PHOTOS)
  @IsInt({ each: true })
  photo_ids?: number[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'User-chosen key points (max 12, 1..200 chars each); each must appear in the story',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_KEY_POINTS)
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(200, { each: true })
  key_points?: string[];

  @ApiPropertyOptional({
    description:
      'Things the story must leave out (max 500 chars); never mentioned in the story',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  leave_out?: string;
}

/** `{type, text}` for paragraph/heading/quote, `{type:'list', items}`, `{type:'photos', photo_ids}`. */
export class StoryBlockDto {
  @ApiProperty({ enum: STORY_BLOCK_TYPES })
  @IsIn(STORY_BLOCK_TYPES)
  type: (typeof STORY_BLOCK_TYPES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(MAX_STORY_TEXT)
  text?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(MAX_STORY_TEXT, { each: true })
  items?: string[];

  @ApiPropertyOptional({
    type: [Number],
    description: 'UploadedFile ids of trip photos',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_STORY_PHOTOS)
  @IsInt({ each: true })
  photo_ids?: number[];
}

export class StoryTagDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  label: string;

  @ApiProperty({ example: 'blue' })
  @IsString()
  @MaxLength(20)
  color: string;
}

export class SaveTripStoryDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title: string;

  @ApiProperty({ type: [StoryBlockDto] })
  @IsArray()
  @ArrayMaxSize(MAX_STORY_BLOCKS)
  @ValidateNested({ each: true })
  @Type(() => StoryBlockDto)
  blocks: StoryBlockDto[];

  @ApiPropertyOptional({ type: [StoryTagDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => StoryTagDto)
  tags?: StoryTagDto[];

  @ApiPropertyOptional({
    description:
      'UploadedFile id of a trip photo; defaults to the first photo used in the blocks',
  })
  @IsOptional()
  @IsInt()
  cover_photo_id?: number;
}

export class GenerateTripStoryResultDto {
  @ApiProperty() title: string;
  @ApiProperty({ type: [StoryBlockDto] }) blocks: StoryBlockDto[];
  @ApiProperty({ type: [StoryTagDto] }) tags: StoryTagDto[];
  @ApiProperty({ type: JournalQuotaDto }) quota: JournalQuotaDto;
}

export class SaveTripStoryResultDto {
  @ApiProperty() blog_entry_id: number;
}
