import { BlogService } from './blog.service';
import { TripAccessService } from '../trip/trip-access.service';
import { getRequestSessionContext } from '../../common/context/request-context';
import { copyFile } from 'fs/promises';

jest.mock('../../common/context/request-context', () => ({
  getRequestSessionContext: jest.fn(),
}));
jest.mock('fs/promises', () => ({
  copyFile: jest.fn(),
  mkdir: jest.fn(),
  unlink: jest.fn(),
}));

const OWNER = 1;
const PARTICIPANT = 2;
const PENDING = 3;
const STRANGER = 4;
const CAR = 100;

/** Evaluates the subset of Prisma `where` that reading the Jurnal uses. */
function matches(row: any, where: any): boolean {
  return Object.entries<any>(where).every(([key, cond]) => {
    if (key === 'OR') return cond.some((w: any) => matches(row, w));
    if (key === 'AND') return cond.every((w: any) => matches(row, w));
    const value = row[key];
    if (cond === null || typeof cond !== 'object') return value === cond;
    if ('in' in cond) return cond.in.includes(value);
    if ('not' in cond) return value !== cond.not;
    if ('some' in cond) return value.some((v: any) => matches(v, cond.some));
    if ('none' in cond)
      return !(value ?? []).some((v: any) => matches(v, cond.none));
    if ('contains' in cond)
      return value.toLowerCase().includes(cond.contains.toLowerCase());
    return matches(value, cond);
  });
}

describe('Jurnal: trip story shared with the other travellers', () => {
  const trip = {
    car_id: CAR,
    shared_users: [
      { user_id: PARTICIPANT, accepted_at: new Date() },
      { user_id: PENDING, accepted_at: null },
    ],
  };
  const entry = (id: number, extra: Record<string, unknown> = {}) => ({
    id,
    user_id: OWNER,
    user: { first_name: 'Ana', last_name: 'Pop' },
    category: 'VEHICLE',
    title: `Entry ${id}`,
    date: new Date(Date.UTC(2026, 0, id)),
    content: 'Text',
    status: 'PUBLISHED',
    is_pinned: true,
    car_id: CAR,
    car: { make: 'Dacia', model: 'Logan' },
    series_id: 9,
    series: { id: 9, title: 'Private series' },
    tags: [],
    images: [],
    created_at: new Date(),
    updated_at: new Date(),
    trips: [] as unknown[],
    hidden_by: [] as { user_id: number }[],
    ...extra,
  });

  let rows: ReturnType<typeof entry>[];
  let writes: jest.Mock;
  let service: BlogService;
  let hide: jest.Mock;
  let unhide: jest.Mock;
  let create: jest.Mock;
  let removeUnreferenced: jest.Mock;
  /** Car access per user; only the owner has it unless a test says otherwise. */
  let carIds: Record<number, number[]>;

  const listed = async (userId: number, filters: any = {}) =>
    (await service.getEntries(userId, filters)).map((e) => e.id);

  beforeEach(() => {
    (getRequestSessionContext as jest.Mock).mockReturnValue(undefined);
    carIds = { [OWNER]: [CAR] };
    rows = [
      entry(10, { trips: [trip] }),
      entry(11, { trips: [trip], status: 'DRAFT' }),
      entry(12), // same author, not a trip story
    ];
    writes = jest.fn();
    hide = jest.fn();
    unhide = jest.fn();
    create = jest.fn(async () => ({
      ...entry(99),
      user_id: PARTICIPANT,
      status: 'DRAFT',
    }));
    removeUnreferenced = jest.fn();
    const prisma = {
      blogEntry: {
        findMany: async ({ where }: any) =>
          rows.filter((r) => matches(r, where)),
        findFirst: async ({ where }: any) =>
          rows.find((r) => matches(r, where)) ?? null,
        update: writes,
        delete: writes,
        create,
      },
      blogEntryHidden: { upsert: hide, deleteMany: unhide },
    } as any;
    const carAccess = {
      getAccessibleCarIds: async (userId: number) => carIds[userId] ?? [],
    } as any;
    const unused = {} as any;
    const tripAccess = new TripAccessService(
      prisma,
      carAccess,
      unused,
      unused,
      unused,
    );
    service = new BlogService(
      prisma,
      unused,
      { removeUnreferenced } as any,
      unused,
      unused,
      tripAccess,
      carAccess,
    );
  });

  it('lets an accepted participant list and read the published story, read-only fields only', async () => {
    expect(await listed(PARTICIPANT)).toEqual([10]);
    const story = await service.getEntry(10, PARTICIPANT);
    expect(story).toMatchObject({
      is_author: false,
      author_name: 'Ana Pop',
      is_pinned: false,
      car_id: null,
      series_id: null,
      series_title: null,
      series_parts: null,
    });
  });

  it('keeps the car id for a participant who can open the car', async () => {
    carIds[PARTICIPANT] = [CAR];
    expect((await service.getEntry(10, PARTICIPANT)).car_id).toBe(CAR);
    expect(await listed(PARTICIPANT, { car_id: CAR })).toEqual([10]);
  });

  it('gives nothing through a car filter the viewer cannot use, or through the pinned filter', async () => {
    expect(await listed(PARTICIPANT, { car_id: CAR })).toEqual([]);
    expect(await listed(PARTICIPANT, { is_pinned: true })).toEqual([]);
  });

  it('hides drafts and unrelated entries of the same author', async () => {
    await expect(service.getEntry(11, PARTICIPANT)).rejects.toThrow(
      'not found',
    );
    await expect(service.getEntry(12, PARTICIPANT)).rejects.toThrow(
      'not found',
    );
  });

  it.each([
    ['pending invite', PENDING],
    ['unrelated user', STRANGER],
  ])('gives nothing to a %s', async (_label, userId) => {
    expect(await listed(userId)).toEqual([]);
    await expect(service.getEntry(10, userId)).rejects.toThrow('not found');
  });

  it('stops giving access once the share is revoked', async () => {
    rows[0].trips = [{ ...trip, shared_users: [] }];
    expect(await listed(PARTICIPANT)).toEqual([]);
    await expect(service.getEntry(10, PARTICIPANT)).rejects.toThrow(
      'not found',
    );
  });

  it('gives nothing in a business context', async () => {
    (getRequestSessionContext as jest.Mock).mockReturnValue({
      type: 'business',
      orgId: 5,
    });
    expect(await listed(PARTICIPANT)).toEqual([]);
  });

  it('keeps update, delete and pin for the author only', async () => {
    await expect(
      service.updateEntry(10, PARTICIPANT, { title: 'x' } as any),
    ).rejects.toThrow('not found');
    await expect(service.deleteEntry(10, PARTICIPANT)).rejects.toThrow(
      'not found',
    );
    await expect(service.togglePin(10, PARTICIPANT)).rejects.toThrow(
      'not found',
    );
    expect(writes).not.toHaveBeenCalled();
  });

  describe('removing from my Jurnal', () => {
    it("hides the story from that reader's list only and can bring it back", async () => {
      await service.hideEntry(10, PARTICIPANT);
      expect(hide).toHaveBeenCalledWith(
        expect.objectContaining({
          create: { blog_entry_id: 10, user_id: PARTICIPANT },
        }),
      );
      rows[0].hidden_by = [{ user_id: PARTICIPANT }];

      expect(await listed(PARTICIPANT)).toEqual([]);
      expect((await service.getEntry(10, PARTICIPANT)).is_hidden).toBe(true);
      expect(await listed(OWNER)).toContain(10);

      await service.unhideEntry(10, PARTICIPANT);
      expect(unhide).toHaveBeenCalledWith({
        where: { blog_entry_id: 10, user_id: PARTICIPANT },
      });
    });

    it('leaves out the story of a trip the reader removed', async () => {
      carIds[PARTICIPANT] = [CAR];
      rows[0].trips = [{ ...trip, hidden_by: [{ user_id: PARTICIPANT }] }];
      expect(await listed(PARTICIPANT)).toEqual([]);
    });

    it('is not offered to the author or to strangers', async () => {
      await expect(service.hideEntry(10, OWNER)).rejects.toThrow(
        'shared with you',
      );
      await expect(service.hideEntry(10, STRANGER)).rejects.toThrow(
        'not found',
      );
      expect(hide).not.toHaveBeenCalled();
    });
  });

  describe('editing a copy', () => {
    beforeEach(() => {
      (copyFile as jest.Mock).mockReset().mockResolvedValue(undefined);
      Object.assign(rows[0], {
        slug: 'trip',
        cover_image_url: '/uploads/blog/cover.jpg',
        content: 'See https://dev.example/uploads/blog/inline.jpg',
        content_json: {
          type: 'doc',
          content: [
            { type: 'image', attrs: { src: '/uploads/blog/inline.jpg' } },
          ],
        },
        images: [{ id: 1, url: '/uploads/blog/cover.jpg', caption: 'Peak' }],
        category: 'VEHICLE',
        vehicle_category: 'TRIP',
        km: 1200,
        tags: [{ id: 1, label: 'Alps', color: 'blue' }],
      });
    });

    const created = () => create.mock.calls[0][0].data;

    it("makes the reader's own draft with its own files and no car they cannot open", async () => {
      await service.copyEntry(10, PARTICIPANT);

      const data = created();
      expect(data).toMatchObject({
        user: { connect: { id: PARTICIPANT } },
        status: 'DRAFT',
        category: 'PERSONAL',
        title: 'Entry 10',
        tags: { create: [{ label: 'Alps', color: 'blue' }] },
      });
      expect(data.car).toBeUndefined();
      expect(data.km).toBeUndefined();
      expect(data.series).toBeUndefined();
      expect(data.trips).toBeUndefined();
      expect(data.is_pinned).toBeUndefined();
      expect(data.slug).not.toBe('trip');
      // Cover and gallery are the same file, so it is copied once; the inline photo once more.
      expect(copyFile).toHaveBeenCalledTimes(2);
      expect(data.cover_image_url).toMatch(/^\/uploads\/blog\/.+\.jpg$/);
      expect(data.cover_image_url).not.toBe('/uploads/blog/cover.jpg');
      expect(data.images.create).toEqual([
        { url: data.cover_image_url, caption: 'Peak' },
      ]);
      expect(data.content).not.toContain('inline.jpg');
      expect(JSON.stringify(data.content_json)).not.toContain('inline.jpg');
      expect(writes).not.toHaveBeenCalled();
    });

    it('keeps the car for a reader who can open it', async () => {
      carIds[PARTICIPANT] = [CAR];
      await service.copyEntry(10, PARTICIPANT);
      expect(created()).toMatchObject({
        category: 'VEHICLE',
        car: { connect: { id: CAR } },
        km: 1200,
      });
    });

    it('refuses a draft, a stranger and the author', async () => {
      await expect(service.copyEntry(11, PARTICIPANT)).rejects.toThrow(
        'not found',
      );
      await expect(service.copyEntry(10, STRANGER)).rejects.toThrow(
        'not found',
      );
      await expect(service.copyEntry(10, OWNER)).rejects.toThrow(
        'shared with you',
      );
      expect(create).not.toHaveBeenCalled();
      expect(copyFile).not.toHaveBeenCalled();
    });

    it('removes the copied files when creating the entry fails', async () => {
      create.mockRejectedValue(new Error('db down'));
      await expect(service.copyEntry(10, PARTICIPANT)).rejects.toThrow(
        'db down',
      );
      const copies = (copyFile as jest.Mock).mock.calls.map(([, to]) => to);
      expect(removeUnreferenced.mock.calls[0][0]).toHaveLength(copies.length);
    });
  });
});
