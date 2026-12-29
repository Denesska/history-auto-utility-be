import { IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { REMINDER_DAYS } from '../../../common/reminders/reminder.util';

const LANGUAGES = ['en', 'ro', 'ru'];
const THEMES = ['light', 'dark', 'auto'];
const VIEW_MODES = ['cards', 'list'];

export class UpdateUserSettingsDto {
    @ApiPropertyOptional({ example: 'en', enum: LANGUAGES })
    @IsOptional()
    @IsString()
    @IsIn(LANGUAGES)
    readonly language?: string;

    @ApiPropertyOptional({ example: 'auto', enum: THEMES })
    @IsOptional()
    @IsString()
    @IsIn(THEMES)
    readonly theme?: string;

    @ApiPropertyOptional({ example: 'cards', enum: VIEW_MODES })
    @IsOptional()
    @IsString()
    @IsIn(VIEW_MODES)
    readonly view_mode?: string;

    @ApiPropertyOptional({ example: true })
    @IsOptional()
    @IsBoolean()
    readonly expiry_reminders_enabled?: boolean;

    // 0 = on the day of expiry. An empty array is valid: no "before" reminders (the day-after one is always sent).
    @ApiPropertyOptional({ example: [7, 3, 1, 0], enum: REMINDER_DAYS, isArray: true })
    @IsOptional()
    @IsArray()
    @IsIn(REMINDER_DAYS, { each: true })
    readonly expiry_reminder_days?: number[];

    @ApiPropertyOptional({ example: true })
    @IsOptional()
    @IsBoolean()
    readonly maintenance_reminders_enabled?: boolean;

    @ApiPropertyOptional({ example: 'EUR', nullable: true, description: 'ISO 4217 code. Null resets to automatic.' })
    @IsOptional()
    @IsString()
    @Matches(/^[A-Z]{3}$/)
    readonly currency?: string | null;

    @ApiPropertyOptional({ example: true })
    @IsOptional()
    @IsBoolean()
    readonly trip_diary_enabled?: boolean;
}
