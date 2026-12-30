import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AttachmentCleanupService } from '../storage/attachment-cleanup.service';
import { LocalUploadService } from '../storage/local-upload.service';
import { randomUUID } from 'crypto';
import { copyFile, mkdir } from 'fs/promises';
import { extname, join } from 'path';
import { BlogEntry, Prisma } from '@prisma/client';
import { CreateBlogEntryDto } from './dto/create-blog-entry.dto';
import { UpdateBlogEntryDto } from './dto/update-blog-entry.dto';
import { GetBlogEntriesDto } from './dto/get-blog-entries.dto';
import {
  BlogEntryDto,
  BlogImageDto,
  BlogTagDto,
  VehicleCategoryDto,
} from './dto/blog-entry.dto';
import {
  VehicleEntryCategory,
  VEHICLE_CATEGORY_LABELS,
} from './enum/vehicle-entry-category.enum';
import { BlogCategory } from './enum/blog-category.enum';
import { BlogStatus } from './enum/blog-status.enum';
import { BlogAccessService } from './blog-access.service';
import { TripAccessService } from '../trip/trip-access.service';
import { CarAccessService } from '../car-access/car-access.service';
import { getRequestSessionContext } from '../../common/context/request-context';
import { DocNode, excerptOf, plainText } from './journal-document.util';
import { BLOG_IMAGE_DIR, saveBlogImage } from './blog-image.util';

const INCLUDE = {
  tags: true,
  images: true,
  car: { select: { make: true, model: true } },
  series: { select: { id: true, title: true } },
  user: { select: { first_name: true, last_name: true } },
} satisfies Prisma.BlogEntryInclude;

/** A file on this server's uploads, relative or absolute, anywhere inside a text. */
const LOCAL_FILE =
  /(?:https?:\/\/[^\/\s"'<>()]+)?\/uploads\/(?:cars|blog|documents)\/[^\/\\?#"'\s<>()]+/g;

type BlogEntryWithRelations = BlogEntry & {
  hidden_by?: { user_id: number }[];
  series: { id: number; title: string } | null;
  tags: { id: number; label: string; color: string }[];
  images: { id: number; url: string; caption: string | null }[];
  car: { make: string; model: string } | null;
  user: { first_name: string; last_name: string };
};

/** Who is reading: their id and the cars they may open (only needed for entries of other authors). */
type Viewer = { userId: number; carIds: number[] };

@Injectable()
export class BlogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly localUploads: LocalUploadService,
    private readonly attachments: AttachmentCleanupService,
    private readonly access: BlogAccessService,
    private readonly tripAccess: TripAccessService,
    private readonly carAccess: CarAccessService,
  ) {}

  async getEntries(
    userId: number,
    filters: GetBlogEntriesDto,
  ): Promise<BlogEntryDto[]> {
    const where: Prisma.BlogEntryWhereInput = {};

    if (filters.category) where.category = filters.category;
    if (filters.car_id != null) where.car_id = filters.car_id;
    if (filters.vehicle_category)
      where.vehicle_category = filters.vehicle_category;
    if (filters.search) {
      where.OR = [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { content: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    const viewer = await this._viewer(userId);
    const readable: Prisma.BlogEntryWhereInput[] = [
      {
        user_id: userId,
        ...(filters.is_pinned != null && { is_pinned: filters.is_pinned }),
      },
    ];
    const shared = await this._sharedWhere(userId, true);
    // Pins belong to the author, and a car filter must not reveal anything about a car the viewer can't open.
    if (
      shared &&
      filters.is_pinned !== true &&
      (filters.car_id == null || viewer.carIds.includes(filters.car_id))
    ) {
      readable.push(shared);
    }
    where.AND = [{ OR: readable }];

    const entries = await this.prisma.blogEntry.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ is_pinned: 'desc' }, { date: 'desc' }],
    });

    const dtos = await Promise.all(entries.map((e) => this._toDto(e, viewer)));
    // Stable: re-places other authors' pinned entries by date, as the viewer sees them unpinned.
    return dtos.sort(
      (a, b) =>
        Number(b.is_pinned) - Number(a.is_pinned) ||
        b.date.localeCompare(a.date),
    );
  }

  async getEntry(id: number, userId: number): Promise<BlogEntryDto> {
    const entry = await this._findReadable(id, userId);
    return await this._toDetailDto(entry, await this._viewer(userId));
  }

  /** Takes someone else's story out of the caller's Journal list; it stays readable from the trip. */
  async hideEntry(id: number, userId: number): Promise<void> {
    await this._findShared(id, userId);
    await this.prisma.blogEntryHidden.upsert({
      where: { blog_entry_id_user_id: { blog_entry_id: id, user_id: userId } },
      create: { blog_entry_id: id, user_id: userId },
      update: {},
    });
  }

  async unhideEntry(id: number, userId: number): Promise<void> {
    await this.prisma.blogEntryHidden.deleteMany({
      where: { blog_entry_id: id, user_id: userId },
    });
  }

  /**
   * The caller's own DRAFT copy of someone else's story. Every photo is copied on disk, so the copy
   * survives the original. Not linked to the trip, no series, not pinned.
   */
  async copyEntry(id: number, userId: number): Promise<BlogEntryDto> {
    const source = await this._findShared(id, userId);
    const viewer = await this._viewer(userId);
    // Without the car the copy is a personal entry: a vehicle entry always needs one.
    const carId =
      source.car_id != null && viewer.carIds.includes(source.car_id)
        ? source.car_id
        : null;
    const isVehicle = source.category === BlogCategory.VEHICLE && carId != null;

    const copies = new Map<string, string>();
    const created: string[] = [];
    try {
      const images: { url: string; caption: string | null }[] = [];
      for (const image of source.images) {
        images.push({
          url: (await this._copyRef(image.url, copies, created)) ?? image.url,
          caption: image.caption,
        });
      }
      const cover = await this._copyRef(
        source.cover_image_url,
        copies,
        created,
      );
      const content = await this._copyInText(source.content, copies, created);
      const doc =
        source.content_json == null
          ? null
          : await this._copyInJson(source.content_json, copies, created);

      const entry = await this.prisma.blogEntry.create({
        data: {
          user: { connect: { id: userId } },
          category: isVehicle ? BlogCategory.VEHICLE : BlogCategory.PERSONAL,
          title: source.title,
          slug: `${(source.slug ?? 'entry').slice(0, 80)}-${randomUUID().slice(0, 8)}`,
          excerpt: source.excerpt,
          date: source.date,
          content,
          content_json: (doc as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          status: BlogStatus.DRAFT,
          cover_gradient: source.cover_gradient,
          cover_image_url: cover,
          car: carId != null ? { connect: { id: carId } } : undefined,
          vehicle_category: isVehicle ? source.vehicle_category : undefined,
          km: isVehicle ? source.km : undefined,
          tags: source.tags.length
            ? {
                create: source.tags.map((t) => ({
                  label: t.label,
                  color: t.color,
                })),
              }
            : undefined,
          images: images.length ? { create: images } : undefined,
        },
        include: INCLUDE,
      });
      return await this._toDetailDto(entry, viewer);
    } catch (err) {
      await this.localUploads.removeUnreferenced(created);
      throw err;
    }
  }

  async createEntry(
    userId: number,
    dto: CreateBlogEntryDto,
  ): Promise<BlogEntryDto> {
    if (dto.category === BlogCategory.VEHICLE && !dto.car_id) {
      throw new BadRequestException(
        'car_id is required for VEHICLE journal entries',
      );
    }
    const isVehicle = dto.category === BlogCategory.VEHICLE;
    const carId = isVehicle ? dto.car_id : undefined;
    if (carId != null) {
      await this.access.assertCarAccess(carId, userId);
    }
    if (isVehicle && dto.series_id != null) {
      await this.access.assertSeries(dto.series_id, userId, carId);
    }

    const isPublishing = dto.status === BlogStatus.PUBLISHED;
    const content = this._textOf(dto.content_json, dto.content) ?? '';
    const entry = await this.prisma.blogEntry.create({
      data: {
        user: { connect: { id: userId } },
        category: dto.category,
        title: dto.title,
        slug: dto.slug,
        excerpt: dto.excerpt ?? excerptOf(content),
        date: new Date(dto.date),
        content,
        content_json:
          (dto.content_json as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        status: dto.status ?? BlogStatus.DRAFT,
        published_at: isPublishing ? new Date() : null,
        is_pinned: dto.is_pinned ?? false,
        cover_gradient: dto.cover_gradient,
        cover_image_url: dto.cover_image_url,
        car: carId != null ? { connect: { id: carId } } : undefined,
        series:
          isVehicle && dto.series_id != null
            ? { connect: { id: dto.series_id } }
            : undefined,
        vehicle_category: isVehicle ? dto.vehicle_category : undefined,
        km: isVehicle ? dto.km : undefined,
        price: isVehicle ? dto.price : undefined,
        tags: dto.tags?.length
          ? {
              create: dto.tags.map((t) => ({ label: t.label, color: t.color })),
            }
          : undefined,
        images: dto.images?.length
          ? { create: this._imageRows(dto.images, dto.image_captions) }
          : undefined,
      },
      include: INCLUDE,
    });
    return await this._toDetailDto(entry, { userId, carIds: [] });
  }

  async updateEntry(
    id: number,
    userId: number,
    dto: UpdateBlogEntryDto,
  ): Promise<BlogEntryDto> {
    const existing = await this._assertOwner(id, userId);

    const isVehicle =
      (dto.category ?? existing.category) === BlogCategory.VEHICLE;
    if (isVehicle && dto.car_id != null && dto.car_id !== existing.car_id) {
      await this.access.assertCarAccess(dto.car_id, userId);
    }
    const carId = dto.car_id !== undefined ? dto.car_id : existing.car_id;
    if (
      isVehicle &&
      carId == null &&
      (dto.car_id !== undefined || dto.category != null)
    ) {
      throw new BadRequestException(
        'car_id is required for VEHICLE journal entries',
      );
    }
    // `undefined` = leave as is, `null` = clear. A series never follows the entry to another car.
    let seriesId = dto.series_id;
    if (!isVehicle) seriesId = null;
    else if (seriesId != null)
      await this.access.assertSeries(seriesId, userId, carId);
    else if (
      seriesId === undefined &&
      existing.series_id != null &&
      carId !== existing.car_id
    )
      seriesId = null;

    const content = this._textOf(dto.content_json, dto.content);
    const isPublishing =
      dto.status === BlogStatus.PUBLISHED && existing.status !== 'PUBLISHED';
    // What the entry pointed to before this update; whatever it no longer uses is removed after.
    const previousImages =
      dto.images != null
        ? await this.prisma.blogImage.findMany({
            where: { blog_entry_id: id },
            select: { url: true, caption: true },
          })
        : [];
    const entry = await this.prisma.blogEntry.update({
      where: { id },
      data: {
        ...(dto.category != null && { category: dto.category }),
        ...(dto.title != null && { title: dto.title }),
        ...(dto.slug != null && { slug: dto.slug }),
        ...(content != null && { excerpt: excerptOf(content) }),
        ...(dto.excerpt != null && { excerpt: dto.excerpt }),
        ...(dto.date != null && { date: new Date(dto.date) }),
        ...(content != null && { content }),
        ...(dto.content_json != null && {
          content_json: dto.content_json as Prisma.InputJsonValue,
        }),
        ...(dto.status != null && { status: dto.status }),
        ...(isPublishing && { published_at: new Date() }),
        ...(dto.is_pinned != null && { is_pinned: dto.is_pinned }),
        ...(dto.cover_gradient != null && {
          cover_gradient: dto.cover_gradient,
        }),
        ...(dto.cover_image_url !== undefined && {
          cover_image_url: dto.cover_image_url,
        }),
        ...(dto.car_id !== undefined && { car_id: dto.car_id }),
        ...(seriesId !== undefined && { series_id: seriesId }),
        ...(dto.vehicle_category !== undefined && {
          vehicle_category: dto.vehicle_category,
        }),
        ...(dto.km !== undefined && { km: dto.km }),
        ...(dto.price !== undefined && { price: dto.price }),
        // Turning a vehicle entry into a personal one drops everything about the car.
        ...(!isVehicle && {
          car_id: null,
          vehicle_category: null,
          km: null,
          price: null,
        }),
        ...(dto.tags != null && {
          tags: {
            deleteMany: {},
            create: dto.tags.map((t) => ({ label: t.label, color: t.color })),
          },
        }),
        ...(dto.images != null && {
          images: {
            deleteMany: {},
            create: this._imageRows(
              dto.images,
              dto.image_captions,
              previousImages,
            ),
          },
        }),
      },
      include: INCLUDE,
    });
    await this.localUploads.removeUnreferenced([
      ...previousImages.map((i) => i.url),
      existing.cover_image_url,
      existing.content,
      existing.content_json,
    ]);
    return await this._toDetailDto(entry, { userId, carIds: [] });
  }

  async deleteEntry(id: number, userId: number): Promise<BlogEntryDto> {
    await this._assertOwner(id, userId);
    const entry = await this.prisma.blogEntry.delete({
      where: { id },
      include: INCLUDE,
    });
    await this.localUploads.removeUnreferenced([
      ...entry.images.map((i) => i.url),
      entry.cover_image_url,
      entry.content,
      entry.content_json,
    ]);
    await this.attachments.removeFor(['journal'], [id]);
    return await this._toDto(entry, { userId, carIds: [] });
  }

  async togglePin(id: number, userId: number): Promise<BlogEntryDto> {
    const entry = await this._assertOwner(id, userId);
    return this.updateEntry(id, userId, { is_pinned: !entry.is_pinned });
  }

  getVehicleCategories(): VehicleCategoryDto[] {
    return Object.values(VehicleEntryCategory).map((value) => ({
      value,
      label: VEHICLE_CATEGORY_LABELS[value],
    }));
  }

  /** The caller's own entry, or another author's story they may read (hidden or not). */
  private async _findReadable(
    id: number,
    userId: number,
  ): Promise<BlogEntryWithRelations> {
    const shared = await this._sharedWhere(userId);
    const entry = await this.prisma.blogEntry.findFirst({
      where: { id, OR: [{ user_id: userId }, ...(shared ? [shared] : [])] },
      include: {
        ...INCLUDE,
        hidden_by: { where: { user_id: userId }, select: { user_id: true } },
      },
    });
    if (!entry) throw new NotFoundException(`Blog entry ${id} not found`);
    return entry;
  }

  /** As `_findReadable`, for the actions only a reader of someone else's entry has. */
  private async _findShared(
    id: number,
    userId: number,
  ): Promise<BlogEntryWithRelations> {
    const entry = await this._findReadable(id, userId);
    if (entry.user_id === userId) {
      throw new BadRequestException({
        code: 'JOURNAL_ENTRY_OWN',
        message: 'Only for entries shared with you',
      });
    }
    return entry;
  }

  /** Copies the file behind a local upload URL or an R2 key into the journal uploads. */
  private async _copyRef(
    url: string | null,
    copies: Map<string, string>,
    created: string[],
  ): Promise<string | null> {
    if (!url) return url;
    const known = copies.get(url);
    if (known) return known;
    const local = url.match(LOCAL_FILE)?.[0];
    let copy: string;
    if (local) {
      const path = local.slice(local.indexOf('/uploads/'));
      const done = copies.get(path);
      if (done) return done;
      copy = `/uploads/blog/${randomUUID()}${extname(path)}`;
      await mkdir(BLOG_IMAGE_DIR, { recursive: true });
      try {
        await copyFile(join(process.cwd(), path), join(process.cwd(), copy));
      } catch (err) {
        // Already broken in the original; nothing that deleting it could take away.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return url;
        created.push(copy);
        throw err;
      }
      copies.set(path, copy);
    } else if (!url.startsWith('/') && !/^[a-z]+:/i.test(url)) {
      const ext = extname(url).slice(1).toLowerCase();
      copy = await saveBlogImage(
        await this.storage.getObjectBuffer(url),
        `image/${ext || 'unknown'}`,
      );
    } else {
      return url; // An external address: no file of ours.
    }
    created.push(copy);
    copies.set(url, copy);
    return copy;
  }

  /** `text` with every local upload in it replaced by a copy. */
  private async _copyInText(
    text: string,
    copies: Map<string, string>,
    created: string[],
  ): Promise<string> {
    for (const [url] of [...text.matchAll(LOCAL_FILE)])
      await this._copyRef(url, copies, created);
    return text.replace(
      LOCAL_FILE,
      (url) =>
        copies.get(url) ??
        copies.get(url.slice(url.indexOf('/uploads/'))) ??
        url,
    );
  }

  /** The same for the rich document; an image `src` may also be an R2 key. */
  private async _copyInJson(
    value: unknown,
    copies: Map<string, string>,
    created: string[],
    key?: string,
  ): Promise<unknown> {
    if (typeof value === 'string') {
      return key === 'src'
        ? this._copyRef(value, copies, created)
        : this._copyInText(value, copies, created);
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value)
        out.push(await this._copyInJson(item, copies, created));
      return out;
    }
    if (value === null || typeof value !== 'object') return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value))
      out[k] = await this._copyInJson(v, copies, created, k);
    return out;
  }

  private async _assertOwner(id: number, userId: number) {
    const entry = await this.prisma.blogEntry.findFirst({
      where: { id, user_id: userId },
    });
    if (!entry) throw new NotFoundException(`Blog entry ${id} not found`);
    return entry;
  }

  /**
   * Published entries of other authors that are the story of a trip the viewer can open. Computed on
   * every read, so revoking the trip share revokes the entry. Trips are personal only.
   */
  private async _sharedWhere(
    userId: number,
    forList = false,
  ): Promise<Prisma.BlogEntryWhereInput | null> {
    if (getRequestSessionContext()?.type === 'business') return null;
    const trip = await this.tripAccess.accessibleTripWhere(userId);
    if (!forList)
      return { status: BlogStatus.PUBLISHED, trips: { some: trip } };
    // Neither removed entries nor stories of removed trips are listed; both stay readable by id.
    return {
      status: BlogStatus.PUBLISHED,
      hidden_by: { none: { user_id: userId } },
      trips: {
        some: { AND: [trip, { hidden_by: { none: { user_id: userId } } }] },
      },
    };
  }

  private async _viewer(userId: number): Promise<Viewer> {
    return { userId, carIds: await this.carAccess.getAccessibleCarIds(userId) };
  }

  /**
   * The gallery is replaced on every save. Without `captions` in the request, each photo keeps
   * the caption it had.
   */
  private _imageRows(
    urls: string[],
    captions: string[] | undefined,
    previous: { url: string; caption: string | null }[] = [],
  ): { url: string; caption: string | null }[] {
    const known = new Map(previous.map((p) => [p.url, p.caption]));
    return urls.map((url, i) => ({
      url,
      caption: captions
        ? captions[i]?.trim() || null
        : (known.get(url) ?? null),
    }));
  }

  /** Plain text of a save, taken from the rich document (search, excerpts and AI history rely on it). */
  private _textOf(
    doc: unknown,
    fallback: string | undefined,
  ): string | undefined {
    return doc ? plainText(doc as DocNode) : fallback;
  }

  /** A single entry also lists the other parts of its series, for "part 2 of 5" and prev/next. */
  private async _toDetailDto(
    e: BlogEntryWithRelations,
    viewer: Viewer,
  ): Promise<BlogEntryDto> {
    const dto = await this._toDto(e, viewer);
    // A series lists entries that were not shared, so only its author sees it.
    if (!e.series_id || !dto.is_author) return dto;
    const parts = await this.prisma.blogEntry.findMany({
      where: { series_id: e.series_id, user_id: e.user_id },
      select: { id: true, title: true, date: true, status: true },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    return {
      ...dto,
      series_parts: parts.map((p) => ({
        id: p.id,
        title: p.title,
        date: p.date.toISOString(),
        status: p.status as any,
      })),
    };
  }

  private async _toDto(
    e: BlogEntryWithRelations,
    viewer: Viewer,
  ): Promise<BlogEntryDto> {
    const isAuthor = e.user_id === viewer.userId;
    const carHidden =
      !isAuthor && e.car_id != null && !viewer.carIds.includes(e.car_id);
    const carName = e.car ? `${e.car.make} ${e.car.model}` : null;
    const images = await Promise.all(
      e.images.map(async (i): Promise<BlogImageDto> => ({
        id: i.id,
        url: await this._resolveUrl(i.url),
        caption: i.caption,
      })),
    );
    const cover_image_url = await this._resolveUrl(
      (e as any).cover_image_url ?? null,
    );
    // Entries saved before the plain text was derived on the server only have the rich document.
    const content =
      e.content || plainText((e as any).content_json as DocNode | null);
    return {
      id: e.id,
      user_id: e.user_id,
      is_author: isAuthor,
      is_hidden: !isAuthor && !!e.hidden_by?.length,
      author_name: `${e.user.first_name} ${e.user.last_name}`.trim(),
      category: e.category as any,
      title: e.title,
      slug: (e as any).slug ?? null,
      excerpt: (e as any).excerpt ?? (excerptOf(content) || null),
      date: e.date.toISOString(),
      content,
      content_json: (e as any).content_json ?? null,
      status: ((e as any).status ?? BlogStatus.DRAFT) as any,
      published_at: (e as any).published_at
        ? new Date((e as any).published_at).toISOString()
        : null,
      is_pinned: isAuthor && e.is_pinned,
      cover_gradient: e.cover_gradient ?? null,
      cover_image_url,
      car_id: carHidden ? null : (e.car_id ?? null),
      car_name: carName,
      vehicle_category: (e.vehicle_category as any) ?? null,
      km: e.km ?? null,
      price: e.price ?? null,
      series_id: isAuthor ? (e.series_id ?? null) : null,
      series_title: isAuthor ? (e.series?.title ?? null) : null,
      series_parts: null,
      tags: e.tags.map((t): BlogTagDto => ({
        id: t.id,
        label: t.label,
        color: t.color,
      })),
      images,
      created_at: e.created_at.toISOString(),
      updated_at: e.updated_at.toISOString(),
    };
  }

  private _resolveUrl(
    url: string | null,
  ): Promise<string | null> | string | null {
    if (!url || url.startsWith('/') || url.startsWith('http')) return url;
    return this.storage.createPresignedGetUrl(url);
  }
}
