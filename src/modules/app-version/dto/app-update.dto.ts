import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  NATIVE_PLATFORMS,
  NativePlatform,
  UpdateStatus,
} from '../app-version.util';

const VERSION_RE = /^[0-9A-Za-z.+-]{1,20}$/;
const MAX_BUILD = 999_999_999;
/** What the app's own store query (Play / App Store) said. */
export const STORE_ANSWERS = ['available', 'none', 'error', 'skipped'] as const;

export class AppCheckDto {
  @ApiProperty({ enum: NATIVE_PLATFORMS })
  @IsIn(NATIVE_PLATFORMS)
  platform: NativePlatform;

  @ApiProperty()
  @Matches(VERSION_RE)
  version: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_BUILD)
  build?: number;

  @ApiPropertyOptional({ enum: STORE_ANSWERS })
  @IsOptional()
  @IsIn(STORE_ANSWERS)
  store?: (typeof STORE_ANSWERS)[number];

  @ApiPropertyOptional({ description: 'Store error text, for diagnosis only' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  storeError?: string;
}

export class AppCheckResultDto {
  @ApiProperty({ enum: ['up-to-date', 'available', 'required'] })
  status: UpdateStatus;

  @ApiProperty({ nullable: true })
  latestVersion: string | null;

  @ApiProperty({ nullable: true })
  latestBuild: number | null;

  @ApiProperty({
    nullable: true,
    description:
      'Last admin "remind again" for this user; overrides an older "Later"',
  })
  remindAt: string | null;
}

export class UpdateAppReleaseDto {
  @ApiProperty()
  @Matches(VERSION_RE)
  latestVersion: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_BUILD)
  latestBuild?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Matches(VERSION_RE)
  minVersion?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_BUILD)
  minBuild?: number | null;
}

export class RemindUpdateDto {
  @ApiPropertyOptional({ description: 'Remind this user only' })
  @ValidateIf((o) => !o.all)
  @IsInt()
  userId?: number;

  @ApiPropertyOptional({ description: 'Remind every outdated user' })
  @IsOptional()
  @IsBoolean()
  all?: boolean;
}

export class AppReleaseDto {
  @ApiProperty({ enum: NATIVE_PLATFORMS })
  platform: NativePlatform;

  @ApiProperty()
  latestVersion: string;

  @ApiProperty({ nullable: true })
  latestBuild: number | null;

  @ApiProperty({ nullable: true })
  minVersion: string | null;

  @ApiProperty({ nullable: true })
  minBuild: number | null;
}

export class OutdatedUserDto {
  userId: number;
  name: string;
  email: string;
  platform: NativePlatform;
  version: string;
  build: number | null;
  lastSeenAt: string;
  required: boolean;
  hasPush: boolean;
  remindedAt: string | null;
  /** Null when a reminder can be sent now. */
  canRemindAt: string | null;
}

export class AdminAppUpdatesDto {
  releases: AppReleaseDto[];
  outdated: OutdatedUserDto[];
}

export class RemindResultDto {
  /** Users marked so the update screen appears again. */
  reminded: number;
  /** Of those, how many got at least one push delivered. */
  pushed: number;
  /** Skipped: reminded too recently. */
  skippedRecent: number;
}
