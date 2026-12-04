import { HttpException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { startOfDay, startOfNextDay, startOfNextWeek, startOfWeek } from '../../ai-usage/ai-time';
import { AiUsageService } from '../../ai-usage/ai-usage.service';
import { JournalQuotaDto } from '../dto/journal-assist.dto';

const limitReached = (reason: 'daily' | 'weekly', retryAt: string) =>
  new HttpException(
    { statusCode: 429, code: 'JOURNAL_GENERATION_LIMIT', reason, retryAt, message: 'Post generation limit reached' },
    429,
  );

/**
 * How many whole posts a user may have written by AI (default 3 per day, 7 per week; Bucharest
 * time, weeks start Monday). A product limit on top of the money budget in AiUsageService: it is
 * enforced even when the budgets are switched off. Only successful generations count.
 */
@Injectable()
export class JournalQuotaService {
  private readonly running = new Set<number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiUsage: AiUsageService,
  ) {}

  async getQuota(userId: number, now = new Date()): Promise<JournalQuotaDto> {
    const settings = await this.aiUsage.getSettings();
    const countSince = (since: Date) =>
      this.prisma.aiUsage.count({
        where: { user_id: userId, feature: 'journal_generate', status: 'ok', created_at: { gte: since } },
      });
    const [dailyUsed, weeklyUsed] = await Promise.all([countSince(startOfDay(now)), countSince(startOfWeek(now))]);
    const dailyLimit = settings.journal_generate_daily;
    const weeklyLimit = settings.journal_generate_weekly;
    const weekLeft = Math.max(0, weeklyLimit - weeklyUsed);
    const remaining = Math.min(Math.max(0, dailyLimit - dailyUsed), weekLeft);
    const reason = remaining > 0 ? null : weekLeft === 0 ? 'weekly' : 'daily';
    return {
      daily_limit: dailyLimit,
      daily_used: dailyUsed,
      weekly_limit: weeklyLimit,
      weekly_used: weeklyUsed,
      remaining,
      limited_by: reason,
      retry_at: reason ? (reason === 'weekly' ? startOfNextWeek(now) : startOfNextDay(now)).toISOString() : null,
    };
  }

  /** Runs a generation if the user has one left. One at a time per user, so parallel requests can't overshoot. */
  async withGeneration<T>(userId: number, generate: () => Promise<T>): Promise<T> {
    if (this.running.has(userId)) {
      throw new HttpException(
        { statusCode: 429, code: 'JOURNAL_GENERATION_RUNNING', message: 'A generation is already running' },
        429,
      );
    }
    this.running.add(userId);
    try {
      const quota = await this.getQuota(userId);
      if (quota.limited_by) throw limitReached(quota.limited_by, quota.retry_at!);
      return await generate();
    } finally {
      this.running.delete(userId);
    }
  }
}
