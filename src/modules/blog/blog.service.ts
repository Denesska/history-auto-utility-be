import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AttachmentCleanupService } from '../storage/attachment-cleanup.service';
import { LocalUploadService } from '../storage/local-upload.service';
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
import { DocNode, excerptOf, plainText } from './journal-document.util';

const INCLUDE = {
  tags: true,
  images: true,
  car: { select: { make: true, model: true } },
  series: { select: { id: true, title: true } },
} satisfies Prisma.BlogEntryInclude;

type BlogEntryWithRelations = BlogEntry & {
  series: { id: number; title: string } | null;
  tags: { id: number; label: string; color: string }[];
  images: { id: number; url: string; caption: string | null }[];
  car: { make: string; model: string } | null;
};

@Injectable()
export class BlogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly localUploads: LocalUploadService,
    private readonly attachments: AttachmentCleanupService,
    private readonly access: BlogAccessService,
  ) {}

  async getEntries(
    userId: number,
    filters: GetBlogEntriesDto,
  ): Promise<BlogEntryDto[]> {
    const where: Prisma.BlogEntryWhereInput = { user_id: userId };

    if (filters.category) where.category = filters.category;
    if (filters.car_id != null) where.car_id = filters.car_id;
    if (filters.vehicle_category)
      where.vehicle_category = filters.vehicle_category;
    if (filters.is_pinned != null) where.is_pinned = filters.is_pinned;
    if (filters.search) {
      where.OR = [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { content: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    const entries = await this.prisma.blogEntry.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ is_pinned: 'desc' }, { date: 'desc' }],
    });

    return Promise.all(entries.map((e) => this._toDto(e)));
  }

  async getEntry(id: number, userId: number): Promise<BlogEntryDto> {
    const entry = await this.prisma.blogEntry.findFirst({
      where: { id, user_id: userId },
      include: INCLUDE,
    });
    if (!entry) throw new NotFoundException(`Blog entry ${id} not found`);
    return await this._toDetailDto(entry);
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
    return await this._toDetailDto(entry);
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
    return await this._toDetailDto(entry);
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
    return await this._toDto(entry);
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

  private async _assertOwner(id: number, userId: number) {
    const entry = await this.prisma.blogEntry.findFirst({
      where: { id, user_id: userId },
    });
    if (!entry) throw new NotFoundException(`Blog entry ${id} not found`);
    return entry;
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
  private async _toDetailDto(e: BlogEntryWithRelations): Promise<BlogEntryDto> {
    const dto = await this._toDto(e);
    if (!e.series_id) return dto;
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

  private async _toDto(e: BlogEntryWithRelations): Promise<BlogEntryDto> {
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
      is_pinned: e.is_pinned,
      cover_gradient: e.cover_gradient ?? null,
      cover_image_url,
      car_id: e.car_id ?? null,
      car_name: carName,
      vehicle_category: (e.vehicle_category as any) ?? null,
      km: e.km ?? null,
      price: e.price ?? null,
      series_id: e.series_id ?? null,
      series_title: e.series?.title ?? null,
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
