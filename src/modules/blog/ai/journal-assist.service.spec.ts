import { BadRequestException, HttpException } from '@nestjs/common';
import { BlogCategory } from '../enum/blog-category.enum';
import { JournalAssistService } from './journal-assist.service';
import { JournalQuotaService } from './journal-quota.service';

const doc = (value: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
});

function setup(used: { day: number; week: number } = { day: 0, week: 0 }) {
  const NOW = new Date('2026-12-02T10:00:00Z'); // a Wednesday
  let call = 0;
  const prisma = {
    aiUsage: {
      count: jest.fn(async () => (call++ % 2 === 0 ? used.day : used.week)),
    },
    car: {
      findUniqueOrThrow: jest.fn(async () => ({ make: 'BMW', model: 'E30' })),
    },
    blogEntry: {
      findMany: jest.fn(async () => [
        {
          id: 7,
          title: 'Pragul stâng',
          date: new Date('2026-11-01'),
          km: null,
          content: 'Am tăiat rugina.',
          content_json: null,
        },
      ]),
    },
  };
  const aiUsage = {
    getSettings: jest.fn(async () => ({
      journal_generate_daily: 3,
      journal_generate_weekly: 7,
    })),
  };
  const access = {
    assertCarAccess: jest.fn(),
    assertSeries: jest.fn(async () => ({ id: 3, title: 'Restaurare' })),
  };
  const ai = {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    json: jest.fn(
      async (_request: { feature: string; parts: { text?: string }[] }) => ({
        title: 'Grund pe prag',
        blocks: [
          {
            type: 'paragraph',
            text: 'După [[7|tăierea ruginii]] am dat grund.',
          },
        ],
        tags: ['restaurare', 'restaurare'],
        category: 'REPAIR',
      }),
    ),
    photoPart: jest.fn(async () => null),
  };
  const quota = new JournalQuotaService(prisma as never, aiUsage as never);
  const service = new JournalAssistService(
    prisma as never,
    access as never,
    ai as never,
    quota,
  );
  return { service, quota, prisma, ai, access, NOW };
}

const generate = {
  actions: ['generate' as const],
  category: BlogCategory.VEHICLE,
  car_id: 1,
  series_id: 3,
  content_json: doc('am dat grund pe prag azi'),
};

describe('JournalAssistService', () => {
  it('never writes a personal entry', async () => {
    const { service, ai } = setup();
    await expect(
      service.assist(1, { ...generate, category: BlogCategory.PERSONAL }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ai.json).not.toHaveBeenCalled();
  });

  it('needs a few notes to generate from', async () => {
    const { service } = setup();
    await expect(
      service.assist(1, { ...generate, content_json: doc('ulei') }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('gives the series history to the model and links back to it', async () => {
    const { service, ai, prisma } = setup();
    const result = await service.assist(1, generate);
    const prompt = ai.json.mock.calls[0][0].parts[0].text!;
    expect(prompt).toContain('ID 7 | 2026-11-01');
    expect(prompt).toContain('Restaurare');
    expect(prisma.blogEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ user_id: 1, car_id: 1, series_id: 3 }),
      }),
    );
    expect(result.linked_entry_ids).toEqual([7]);
    expect(result.tags).toEqual(['restaurare']);
  });

  it.each([
    ['daily', { day: 3, week: 3 }],
    ['weekly', { day: 0, week: 7 }],
  ])('stops at the %s limit', async (reason, used) => {
    const { service, ai } = setup(used);
    const error = await service.assist(1, generate).catch((e) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getResponse()).toMatchObject({
      code: 'JOURNAL_GENERATION_LIMIT',
      reason,
    });
    expect(ai.json).not.toHaveBeenCalled();
  });

  it('reports what is left and when a limit lifts', async () => {
    const { quota, NOW } = setup({ day: 1, week: 6 });
    await expect(quota.getQuota(1, NOW)).resolves.toMatchObject({
      remaining: 1,
      limited_by: null,
    });
    const full = setup({ day: 2, week: 7 });
    // Monday 00:00 in Bucharest (UTC+2 in winter).
    await expect(full.quota.getQuota(1, NOW)).resolves.toMatchObject({
      limited_by: 'weekly',
      retry_at: '2026-12-06T22:00:00.000Z',
    });
  });

  it('does not let parallel requests overshoot', async () => {
    const { quota } = setup();
    let release!: () => void;
    const first = quota.withGeneration(
      1,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    await expect(
      quota.withGeneration(1, async () => undefined),
    ).rejects.toBeInstanceOf(HttpException);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await first;
  });
});
