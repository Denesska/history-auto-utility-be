import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { localDay } from './activity-date.util';

export type ClientPlatform = 'ios' | 'android' | 'web';

interface PendingInstall {
  userId: number;
  platform: 'ios' | 'android';
  version: string;
  build: number | null;
  lastSeen: Date;
}

interface PendingDay {
  userId: number;
  day: string;
  requests: number;
  firstSeen: Date;
  lastSeen: Date;
  platform: ClientPlatform | null;
  appVersion: string | null;
}

/**
 * Records "this user was active today" for the admin stats page.
 *
 * Hits are buffered in memory and flushed once a minute, so tracking costs
 * one Map write per request instead of a DB round-trip. Losing up to a
 * minute of counts on a restart is acceptable — the day row itself is
 * recreated on the user's next request.
 */
@Injectable()
export class ActivityService implements OnModuleDestroy {
  private readonly _logger = new Logger(ActivityService.name);
  private _pending = new Map<string, PendingDay>();
  private _installs = new Map<string, PendingInstall>();

  constructor(private readonly prisma: PrismaService) {}

  record(
    userId: number,
    platform: ClientPlatform | null,
    appVersion: string | null,
    appBuild: number | null = null,
  ): void {
    const now = new Date();
    if ((platform === 'android' || platform === 'ios') && appVersion) {
      const installKey = `${userId}:${platform}`;
      const previous = this._installs.get(installKey);
      const build =
        appBuild ?? (previous?.version === appVersion ? previous.build : null);
      this._installs.set(installKey, {
        userId,
        platform,
        version: appVersion,
        build,
        lastSeen: now,
      });
    }
    const day = localDay(now);
    const key = `${userId}:${day}`;
    const entry = this._pending.get(key);
    if (entry) {
      entry.requests++;
      entry.lastSeen = now;
      entry.platform = platform ?? entry.platform;
      entry.appVersion = appVersion ?? entry.appVersion;
    } else {
      this._pending.set(key, {
        userId,
        day,
        requests: 1,
        firstSeen: now,
        lastSeen: now,
        platform,
        appVersion,
      });
    }
  }

  @Interval(60_000)
  async flush(): Promise<void> {
    await this.flushInstallations();
    if (this._pending.size === 0) return;
    const batch = [...this._pending.values()];
    this._pending = new Map();

    try {
      await this.prisma.$transaction([
        ...batch.map((e) =>
          this.prisma.userActivityDay.upsert({
            where: {
              user_id_date: {
                user_id: e.userId,
                date: new Date(`${e.day}T00:00:00Z`),
              },
            },
            create: {
              user_id: e.userId,
              date: new Date(`${e.day}T00:00:00Z`),
              platform: e.platform,
              app_version: e.appVersion,
              request_count: e.requests,
              first_seen_at: e.firstSeen,
              last_seen_at: e.lastSeen,
            },
            update: {
              request_count: { increment: e.requests },
              last_seen_at: e.lastSeen,
              ...(e.platform ? { platform: e.platform } : {}),
              ...(e.appVersion ? { app_version: e.appVersion } : {}),
            },
          }),
        ),
        ...batch.map((e) =>
          this.prisma.user.updateMany({
            where: {
              id: e.userId,
              OR: [
                { last_active_at: null },
                { last_active_at: { lt: e.lastSeen } },
              ],
            },
            data: { last_active_at: e.lastSeen },
          }),
        ),
      ]);
    } catch (err) {
      // A user deleted between the hit and the flush fails the FK — drop the
      // batch rather than retrying forever; it's analytics, not data.
      this._logger.warn(
        `activity flush failed (${batch.length} entries dropped): ${(err as Error)?.message}`,
      );
    }
  }

  /** Kept apart from the day counters so that a problem with one never drops the other. */
  private async flushInstallations(): Promise<void> {
    if (this._installs.size === 0) return;
    const batch = [...this._installs.values()];
    this._installs = new Map();

    for (const e of batch) {
      try {
        await this.prisma.appInstallation.upsert({
          where: {
            user_id_platform: { user_id: e.userId, platform: e.platform },
          },
          create: {
            user_id: e.userId,
            platform: e.platform,
            app_version: e.version,
            app_build: e.build,
            last_seen_at: e.lastSeen,
          },
          update: {
            app_version: e.version,
            last_seen_at: e.lastSeen,
            ...(e.build ? { app_build: e.build } : {}),
          },
        });
      } catch (err) {
        this._logger.warn(
          `app version flush failed for user=${e.userId}: ${(err as Error)?.message}`,
        );
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
  }
}
