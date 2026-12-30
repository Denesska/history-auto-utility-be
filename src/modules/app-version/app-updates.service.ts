import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PushService } from '../notifications/push.service';
import {
  NativePlatform,
  NATIVE_PLATFORMS,
  decideUpdate,
  isOlder,
} from './app-version.util';
import {
  AdminAppUpdatesDto,
  AppCheckDto,
  AppCheckResultDto,
  AppReleaseDto,
  OutdatedUserDto,
  RemindResultDto,
  UpdateAppReleaseDto,
} from './dto/app-update.dto';

/** Minimum time between two reminders to the same user. */
export const REMIND_COOLDOWN_MS = 6 * 60 * 60 * 1000;

const PUSH_PLATFORM = {
  android: 'ANDROID',
  ios: 'IOS',
} as const satisfies Record<NativePlatform, string>;

@Injectable()
export class AppUpdatesService {
  private readonly logger = new Logger('AppVersionCheck');

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  /** Answers an app's update check, records what it runs and logs one line about it. */
  async check(dto: AppCheckDto, userId?: number): Promise<AppCheckResultDto> {
    const release = await this.prisma.appRelease.findUnique({
      where: { platform: dto.platform },
    });
    const status = decideUpdate(dto, release);
    let remindAt: Date | null = null;

    if (userId) {
      const seen = {
        app_version: dto.version,
        app_build: dto.build ?? null,
        last_seen_at: new Date(),
      };
      try {
        const row = await this.prisma.appInstallation.upsert({
          where: {
            user_id_platform: { user_id: userId, platform: dto.platform },
          },
          create: { user_id: userId, platform: dto.platform, ...seen },
          update: seen,
        });
        remindAt = row.remind_requested_at;
      } catch (err) {
        this.logger.warn(
          `could not record app version of user=${userId}: ${(err as Error)?.message}`,
        );
      }
    }

    const fmt = (version?: string | null, build?: number | null) =>
      version || build ? `${version ?? '?'}(${build ?? '-'})` : '-';
    const storeError = dto.storeError
      ? ` error="${dto.storeError.replace(/[\r\n"]+/g, ' ')}"`
      : '';
    this.logger.log(
      `check user=${userId ?? 'anon'} ${dto.platform} ${fmt(dto.version, dto.build)} store=${dto.store ?? '-'}${storeError}` +
        ` -> ${status} latest=${fmt(release?.latest_version, release?.latest_build)}` +
        ` min=${fmt(release?.min_version, release?.min_build)}${remindAt ? ` remindedAt=${remindAt.toISOString()}` : ''}`,
    );

    return {
      status,
      latestVersion: release?.latest_version ?? null,
      latestBuild: release?.latest_build ?? null,
      remindAt:
        status === 'up-to-date' ? null : (remindAt?.toISOString() ?? null),
    };
  }

  async overview(): Promise<AdminAppUpdatesDto> {
    const releases = await this.prisma.appRelease.findMany({
      orderBy: { platform: 'asc' },
    });
    return {
      releases: releases.map((r) => this.toReleaseDto(r)),
      outdated: await this.outdated(),
    };
  }

  async saveRelease(
    platform: string,
    dto: UpdateAppReleaseDto,
  ): Promise<AppReleaseDto> {
    if (!(NATIVE_PLATFORMS as readonly string[]).includes(platform))
      throw new NotFoundException('Unknown platform');
    const latest = {
      version: dto.latestVersion,
      build: dto.latestBuild ?? null,
    };
    const min = {
      version: dto.minVersion || null,
      build: dto.minBuild ?? null,
    };
    // A minimum above the newest published app would block everybody with nothing to update to.
    if (isOlder(latest, min) || (min.build != null && latest.build == null)) {
      throw new BadRequestException({
        code: 'MIN_ABOVE_LATEST',
        message:
          'The minimum version cannot be newer than the latest published one',
      });
    }
    const data = {
      latest_version: latest.version,
      latest_build: latest.build,
      min_version: min.version,
      min_build: min.build,
    };
    const row = await this.prisma.appRelease.upsert({
      where: { platform },
      create: { platform, ...data },
      update: data,
    });
    this.logger.log(
      `release config ${platform}: latest=${latest.version}(${latest.build ?? '-'}) min=${min.version ?? '-'}(${min.build ?? '-'})`,
    );
    return this.toReleaseDto(row);
  }

  /** Users whose last used native app is older than the published one, most recently seen first. */
  async outdated(userId?: number): Promise<OutdatedUserDto[]> {
    const releases = await this.prisma.appRelease.findMany();
    if (releases.length === 0) return [];
    const rows = await this.prisma.appInstallation.findMany({
      where: {
        user_id: userId,
        platform: { in: releases.map((r) => r.platform) },
        user: { disabled_at: null },
      },
      include: {
        user: {
          select: {
            first_name: true,
            last_name: true,
            email: true,
            push_tokens: { select: { platform: true } },
          },
        },
      },
      orderBy: { last_seen_at: 'desc' },
    });

    const now = Date.now();
    return rows.flatMap((row) => {
      const release = releases.find((r) => r.platform === row.platform)!;
      const status = decideUpdate(
        { version: row.app_version, build: row.app_build },
        release,
      );
      if (status === 'up-to-date') return [];
      const canRemindAt = row.remind_requested_at
        ? row.remind_requested_at.getTime() + REMIND_COOLDOWN_MS
        : 0;
      return [
        {
          userId: row.user_id,
          name: `${row.user.first_name} ${row.user.last_name}`.trim(),
          email: row.user.email,
          platform: row.platform as NativePlatform,
          version: row.app_version,
          build: row.app_build,
          lastSeenAt: row.last_seen_at.toISOString(),
          required: status === 'required',
          hasPush: row.user.push_tokens.some(
            (t) => t.platform === PUSH_PLATFORM[row.platform as NativePlatform],
          ),
          remindedAt: row.remind_requested_at?.toISOString() ?? null,
          canRemindAt:
            canRemindAt > now ? new Date(canRemindAt).toISOString() : null,
        },
      ];
    });
  }

  /**
   * Makes the update screen come back and pushes a notification, only to outdated users. Each
   * installation is claimed with a conditional update first, so a double tap or two admins at once
   * cannot send twice within {@link REMIND_COOLDOWN_MS}.
   */
  async remind(target: {
    userId?: number;
    all?: boolean;
  }): Promise<RemindResultDto> {
    if (!target.all && !target.userId)
      throw new BadRequestException('userId or all is required');
    const outdated = await this.outdated(
      target.all ? undefined : target.userId,
    );
    const result: RemindResultDto = {
      reminded: 0,
      pushed: 0,
      skippedRecent: 0,
    };

    const claimedByUser = new Map<number, NativePlatform[]>();
    const skipped = new Set<number>();
    for (const row of outdated) {
      const now = new Date();
      const claim = await this.prisma.appInstallation.updateMany({
        where: {
          user_id: row.userId,
          platform: row.platform,
          OR: [
            { remind_requested_at: null },
            {
              remind_requested_at: {
                lt: new Date(now.getTime() - REMIND_COOLDOWN_MS),
              },
            },
          ],
        },
        data: { remind_requested_at: now },
      });
      if (claim.count === 0) skipped.add(row.userId);
      else
        claimedByUser.set(row.userId, [
          ...(claimedByUser.get(row.userId) ?? []),
          row.platform,
        ]);
    }

    for (const [userId, platforms] of claimedByUser) {
      result.reminded++;
      let pushed = false;
      for (const platform of platforms) {
        try {
          if (
            (await this.push.sendAppUpdate(userId, PUSH_PLATFORM[platform])) ===
            'sent'
          )
            pushed = true;
        } catch (err) {
          this.logger.warn(
            `update reminder push failed for user=${userId}: ${(err as Error)?.message}`,
          );
        }
      }
      if (pushed) result.pushed++;
    }
    result.skippedRecent = [...skipped].filter(
      (id) => !claimedByUser.has(id),
    ).length;
    this.logger.log(
      `remind ${target.all ? 'all' : `user=${target.userId}`}: reminded=${result.reminded} pushed=${result.pushed} skippedRecent=${result.skippedRecent}`,
    );
    return result;
  }

  private toReleaseDto(row: {
    platform: string;
    latest_version: string;
    latest_build: number | null;
    min_version: string | null;
    min_build: number | null;
  }): AppReleaseDto {
    return {
      platform: row.platform as NativePlatform,
      latestVersion: row.latest_version,
      latestBuild: row.latest_build,
      minVersion: row.min_version,
      minBuild: row.min_build,
    };
  }
}
