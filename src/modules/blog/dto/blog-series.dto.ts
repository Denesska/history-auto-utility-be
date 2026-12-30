import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateBlogSeriesDto {
  @ApiProperty()
  @IsInt()
  car_id: number;

  @ApiProperty({ example: 'Restoring the E30' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;
}

export class RenameBlogSeriesDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;
}

export class GetBlogSeriesDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsInt()
  @Transform(({ value }) => (value != null ? Number(value) : undefined))
  car_id?: number;
}

export class BlogSeriesDto {
  @ApiProperty() id: number;
  @ApiProperty() car_id: number;
  @ApiProperty() title: string;
  @ApiProperty() entry_count: number;
  @ApiProperty({ nullable: true }) last_entry_date: string | null;
}
