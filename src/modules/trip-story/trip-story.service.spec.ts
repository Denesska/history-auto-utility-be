import { TripStoryService } from './trip-story.service';

const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h));
const moment = (id: number, h: number, text: string) => ({
  id,
  happened_at: at(h),
  happened_time_known: true,
  text,
  rating: null,
  location_name: null,
  expense: null,
});
const photo = (id: number, momentId: number, h: number) => ({
  id,
  url: `https://files/${id}`,
  thumb_url: '',
  context_type: 'trip_moment',
  context_id: momentId,
  expense_id: null,
  taken_at: at(h),
  caption: '',
  location_name: null,
});

describe('TripStoryService.generate photos', () => {
  const longNote =
    'A long climb in fog, then the sun came out exactly at the top and we stopped for an hour to look around.';
  let sent: Array<{ text?: string; inlineData?: unknown }>;
  let service: TripStoryService;

  beforeEach(() => {
    const ctx = {
      trip: {
        name: 'Alps',
        destination: null,
        start_date: at(0),
        end_date: at(0),
        finished_at: at(20),
        start_mileage: null,
        end_mileage: null,
        currency: 'EUR',
        budget: null,
        summary: { total: 0, expense_count: 0, unconverted_count: 0 },
      },
      car: { make: 'BMW', model: 'X3' },
      expenses: [],
      moments: [moment(70, 9, 'Coffee stop'), moment(50, 10, longNote)],
      photos: [photo(1, 70, 9), photo(2, 50, 10)],
    };
    const ai = {
      photoPartFromBuffer: (b: Buffer) =>
        Promise.resolve({
          inlineData: { mimeType: 'image/jpeg', data: b.toString() },
        }),
      json: (request: { parts: typeof sent }) => {
        sent = request.parts;
        return Promise.resolve({
          title: 'T',
          blocks: [{ type: 'photos', photos: [0, 0, 9] }],
          tags: [],
        });
      },
    };
    const quota = {
      withGeneration: (_u: number, run: () => unknown) => run(),
      getQuota: () => Promise.resolve({}),
    };
    service = new TripStoryService(
      {
        trip: {
          findUniqueOrThrow: () => Promise.resolve({ journal_entry: null }),
        },
      } as never,
      { getTripStoryContext: () => Promise.resolve(ctx) } as never,
      {} as never,
      {} as never,
      ai as never,
      quota as never,
    );
    jest
      .spyOn(
        service as unknown as {
          download: (url: string) => Promise<Buffer | null>;
        },
        'download',
      )
      .mockImplementation((url) =>
        Promise.resolve(url.endsWith('/1') ? null : Buffer.from(url)),
      );
  });

  const generate = () =>
    service.generate(1, 1, {
      tone: 'warm',
      lang: 'en',
      photo_ids: [2, 1],
    } as never);

  it('labels each photo with the memory it belongs to and sends the image after its label', async () => {
    await generate();
    expect(sent[0].text).toContain(
      `- Memory 2 | 2026-12-20 10:00 | note <<<${longNote}>>>`,
    );
    expect(sent[1].text).toBe('Photo 0 — from Memory 2');
    expect(sent[2].inlineData).toBeDefined();
  });

  it('marks a photo that could not be loaded', async () => {
    await generate();
    expect(sent[3].text).toBe('Photo 1 (not shown) — from Memory 1');
    expect(sent).toHaveLength(4);
  });

  it('maps photo indexes back to file ids, each at most once', async () => {
    expect((await generate()).blocks).toEqual([
      { type: 'photos', photo_ids: [2] },
    ]);
  });
});

describe('TripStoryService: a story written by someone else', () => {
  const AUTHOR = 1;
  const PARTICIPANT = 2;

  function build() {
    const update = jest.fn();
    const create = jest.fn();
    const prisma = {
      trip: {
        findUniqueOrThrow: () =>
          Promise.resolve({ car_id: 3, journal_entry: { user_id: AUTHOR } }),
        update,
      },
      blogEntry: { create },
    };
    const ctx = {
      trip: { finished_at: at(20) },
      expenses: [],
      moments: [moment(50, 10, 'A note')],
      photos: [],
    };
    const trips = { getTripStoryContext: () => Promise.resolve(ctx) };
    const unused = {} as any;
    const service = new TripStoryService(
      prisma as any,
      trips as any,
      unused,
      unused,
      unused,
      unused,
    );
    return { service, update, create };
  }

  it('cannot be replaced by a participant saving their own', async () => {
    const { service, update, create } = build();

    await expect(
      service.save(1, PARTICIPANT, { blocks: [] } as any),
    ).rejects.toMatchObject({
      response: { code: 'TRIP_STORY_ALREADY_WRITTEN' },
    });
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
