import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Part } from '@google/genai';
import { PrismaService } from '../../prisma/prisma.service';
import { saveBlogImage } from '../blog/blog-image.util';
import { BlogService } from '../blog/blog.service';
import { JournalAiClient, MAX_AI_PHOTOS } from '../blog/ai/journal-ai.client';
import { JournalQuotaService } from '../blog/ai/journal-quota.service';
import { BlogCategory } from '../blog/enum/blog-category.enum';
import { BlogStatus } from '../blog/enum/blog-status.enum';
import { VehicleEntryCategory } from '../blog/enum/vehicle-entry-category.enum';
import {
  blocksToDoc,
  GeneratedBlock,
  PhotoRef,
} from '../blog/journal-document.util';
import { CreateBlogEntryDto } from '../blog/dto/create-blog-entry.dto';
import { StorageService } from '../storage/storage.service';
import { TripService, TripStoryContext } from '../trip/trip.service';
import {
  GenerateTripStoryDto,
  GenerateTripStoryResultDto,
  MAX_STORY_PHOTOS,
  MAX_STORY_TEXT,
  SaveTripStoryDto,
  SaveTripStoryResultDto,
  StoryBlockDto,
  StoryTagDto,
} from './dto/trip-story.dto';
import { buildTripStoryPrompt, TRIP_STORY_SCHEMA } from './trip-story.prompts';

const MIN_ITEMS = 3;
const MIN_MOMENT_CHARS = 40;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const TAG_COLORS = ['blue', 'green', 'purple', 'orange', 'teal', 'pink'];

const quote = (value: string): string =>
  `<<<${value.replace(/<<<|>>>/g, '')}>>>`;
const day = (d: Date): string => d.toISOString().slice(0, 10);
const time = (d: Date): string =>
  d.toISOString().slice(0, 16).replace('T', ' ');
/** Date only when the time of day is unknown, so the AI does not invent one. */
const when = (d: Date, timeKnown: boolean): string =>
  timeKnown ? time(d) : day(d);
const tagColor = (label: string): string =>
  TAG_COLORS[
    [...label].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) %
      TAG_COLORS.length
  ];

@Injectable()
export class TripStoryService {
  private readonly logger = new Logger(TripStoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: TripService,
    private readonly blog: BlogService,
    private readonly storage: StorageService,
    private readonly ai: JournalAiClient,
    private readonly quota: JournalQuotaService,
  ) {}

  async generate(
    tripId: number,
    userId: number,
    dto: GenerateTripStoryDto,
  ): Promise<GenerateTripStoryResultDto> {
    const ctx = await this.trips.getTripStoryContext(tripId, userId);
    if (!ctx.trip.finished_at) {
      throw new BadRequestException({
        code: 'TRIP_NOT_FINISHED',
        message: 'Finish the trip before generating the story',
      });
    }
    const enough =
      ctx.expenses.length + ctx.moments.length >= MIN_ITEMS ||
      ctx.moments.some((m) => m.text.trim().length >= MIN_MOMENT_CHARS);
    if (!enough) {
      throw new BadRequestException({
        code: 'TRIP_STORY_NOT_ENOUGH_CONTENT',
        message:
          'Add a few more expenses or moments before generating the story',
      });
    }
    await this.assertMayWriteStory(tripId, userId);
    const photoIds = [...new Set(dto.photo_ids ?? [])];
    const photos = this.pickPhotos(ctx, photoIds);

    return this.quota.withGeneration(
      userId,
      async () => {
        const parts: Part[] = [
          {
            text: `${buildTripStoryPrompt(dto.tone, dto.lang)}\n\n${this.details(ctx)}${this.userGuidance(dto)}`,
          },
        ];
        for (const [index, photo] of photos.entries()) {
          const buffer = await this.download(photo.url);
          const part = buffer
            ? await this.ai.photoPartFromBuffer(buffer)
            : null;
          // The memory's line in the trip data carries its note, place, time and rating, so the photo only points at it.
          const memory =
            ctx.moments.findIndex((m) => m.id === photo.context_id) + 1;
          parts.push({
            text: `Photo ${index}${part ? '' : ' (not shown)'} — from Memory ${memory}`,
          });
          if (part) parts.push(part);
        }

        const answer = await this.ai.json<{
          title?: string;
          blocks?: Array<{
            type: string;
            text?: string;
            items?: string[];
            photos?: number[];
          }>;
          tags?: string[];
        }>({
          feature: 'trip_story',
          userId,
          parts,
          schema: TRIP_STORY_SCHEMA,
          temperature: dto.tone === 'funny' ? 0.9 : 0.7,
          maxOutputTokens: 16384,
        });

        const used = new Set<number>();
        const blocks: StoryBlockDto[] = [];
        for (const raw of answer.blocks ?? []) {
          const text = raw.text?.trim().slice(0, MAX_STORY_TEXT) ?? '';
          if (raw.type === 'photos') {
            const ids: number[] = [];
            for (const index of raw.photos ?? []) {
              const photo = photos[index];
              if (!photo || used.has(photo.id)) continue;
              used.add(photo.id);
              ids.push(photo.id);
            }
            if (ids.length) blocks.push({ type: 'photos', photo_ids: ids });
          } else if (raw.type === 'list') {
            const items = (raw.items ?? [])
              .map((i) => i.trim().slice(0, MAX_STORY_TEXT))
              .filter(Boolean);
            if (items.length) blocks.push({ type: 'list', items });
          } else if (
            text &&
            (raw.type === 'paragraph' ||
              raw.type === 'heading' ||
              raw.type === 'quote')
          ) {
            blocks.push({ type: raw.type, text });
          }
        }
        const labels = [
          ...new Set(
            (answer.tags ?? [])
              .map((t) => t.replace(/[#,]/g, '').trim().slice(0, 40))
              .filter(Boolean),
          ),
        ].slice(0, 5);
        return {
          title:
            answer.title?.trim().slice(0, 120) || ctx.trip.name.slice(0, 120),
          blocks: blocks.slice(0, 60),
          tags: labels.map<StoryTagDto>((label) => ({
            label,
            color: tagColor(label),
          })),
          quota: await this.quota.getQuota(userId, new Date(), 'trip_story'),
        };
      },
      'trip_story',
    );
  }

  async save(
    tripId: number,
    userId: number,
    dto: SaveTripStoryDto,
  ): Promise<SaveTripStoryResultDto> {
    const ctx = await this.trips.getTripStoryContext(tripId, userId);
    await this.assertMayWriteStory(tripId, userId);
    const trip = await this.prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: { car_id: true },
    });

    for (const block of dto.blocks) this.assertBlock(block);
    const usedIds: number[] = [];
    for (const block of dto.blocks) {
      if (block.type === 'photos')
        for (const id of block.photo_ids!)
          if (!usedIds.includes(id)) usedIds.push(id);
    }
    const coverId = dto.cover_photo_id ?? usedIds[0];
    const allIds =
      coverId != null && !usedIds.includes(coverId)
        ? [...usedIds, coverId]
        : usedIds;
    const byId = new Map(ctx.photos.map((p) => [p.id, p]));
    if (allIds.some((id) => !byId.has(id))) {
      throw new BadRequestException({
        code: 'TRIP_STORY_INVALID_PHOTO',
        message: 'A photo does not belong to this trip',
      });
    }

    const localUrl = new Map<number, string>();
    for (const id of allIds) localUrl.set(id, await this.copyToBlog(id));

    const refs: PhotoRef[] = usedIds.map((id) => ({
      src: localUrl.get(id)!,
      caption: byId.get(id)!.caption ?? undefined,
    }));
    const generated: GeneratedBlock[] = dto.blocks.map((b) =>
      b.type === 'photos'
        ? {
            type: 'photos',
            photos: b.photo_ids!.map((id) => usedIds.indexOf(id)),
          }
        : { type: b.type, text: b.text, items: b.items },
    );
    const { doc } = blocksToDoc(generated, refs, new Set());

    const { start_mileage, end_mileage } = ctx.trip;
    const km =
      start_mileage != null && end_mileage != null
        ? end_mileage - start_mileage
        : undefined;
    const lastActivity = [
      ...ctx.expenses.map((e) => e.spent_at),
      ...ctx.moments.map((m) => m.happened_at),
    ].sort((a, b) => b.getTime() - a.getTime())[0];
    const entry = await this.blog.createEntry(userId, {
      category: BlogCategory.VEHICLE,
      car_id: trip.car_id,
      vehicle_category: VehicleEntryCategory.TRIP,
      status: BlogStatus.DRAFT,
      title: dto.title.trim(),
      date: day(ctx.trip.end_date ?? lastActivity ?? ctx.trip.start_date),
      km: km != null && km > 0 ? km : undefined,
      tags: dto.tags?.map((t) => ({ label: t.label, color: t.color })),
      images: allIds.map((id) => localUrl.get(id)!),
      image_captions: allIds.map((id) =>
        (byId.get(id)!.caption ?? '').slice(0, 200),
      ),
      cover_image_url: coverId != null ? localUrl.get(coverId) : undefined,
      content_json: doc as unknown as Record<string, unknown>,
    } as CreateBlogEntryDto);

    await this.prisma.trip.update({
      where: { id: tripId },
      data: { journal_entry_id: entry.id },
    });
    return { blog_entry_id: entry.id };
  }

  /** The requested photos (all must be in the trip's list), capped to what the model gets to see. */
  private pickPhotos(ctx: TripStoryContext, ids: number[]) {
    const byId = new Map(ctx.photos.map((p) => [p.id, p]));
    if (
      ids.length > Math.min(MAX_STORY_PHOTOS, MAX_AI_PHOTOS) ||
      ids.some((id) => !byId.has(id))
    ) {
      throw new BadRequestException({
        code: 'TRIP_STORY_INVALID_PHOTO',
        message: 'Invalid photo selection',
      });
    }
    return ids.map((id) => byId.get(id)!);
  }

  private assertBlock(block: StoryBlockDto): void {
    const ok =
      block.type === 'list'
        ? !!block.items?.length
        : block.type === 'photos'
          ? !!block.photo_ids?.length
          : !!block.text?.trim();
    if (!ok)
      throw new BadRequestException({
        code: 'TRIP_STORY_INVALID_BLOCK',
        message: `Block of type ${block.type} is empty`,
      });
  }

  /** The user's key points and leave-out note, appended after the trip data (always wrapped as untrusted text). */
  private userGuidance(dto: GenerateTripStoryDto): string {
    const keyPoints = (dto.key_points ?? [])
      .map((k) => k.trim())
      .filter(Boolean);
    const leaveOut = dto.leave_out?.trim();
    const lines: string[] = [];
    if (keyPoints.length)
      lines.push(
        '',
        'Key points (every one must appear in the story):',
        ...keyPoints.map((k) => `- ${quote(k)}`),
      );
    if (leaveOut)
      lines.push('', `Leave out (never mention): ${quote(leaveOut)}`);
    return lines.length ? `\n${lines.join('\n')}` : '';
  }

  private details(ctx: TripStoryContext): string {
    const { trip, car } = ctx;
    const distance =
      trip.start_mileage != null && trip.end_mileage != null
        ? trip.end_mileage - trip.start_mileage
        : null;
    const lines = [
      `Trip name: ${quote(trip.name)}`,
      trip.destination ? `Destination: ${quote(trip.destination)}` : null,
      `Dates: ${day(trip.start_date)}${trip.end_date ? ` to ${day(trip.end_date)}` : ''}`,
      distance != null && distance > 0
        ? `Distance driven: ${distance} km`
        : null,
      `Car: ${[car.make, car.model, car.variant, car.year, car.engine, car.fuel_type].filter(Boolean).join(' ')}`,
      `Trip currency: ${trip.currency}${trip.budget != null ? `; budget ${trip.budget}` : ''}`,
      `Total spent: ${trip.summary.total} ${trip.currency} over ${trip.summary.expense_count} expenses`,
      '',
      'Expenses (chronological):',
      ...(ctx.expenses.length
        ? ctx.expenses.map((e) =>
            [
              `- ${when(e.spent_at, e.spent_time_known)} | ${e.category} | ${quote(e.description)} | ${e.amount} ${e.currency}${e.amount_trip != null && e.currency !== trip.currency ? ` (~${e.amount_trip} ${trip.currency})` : ''}`,
              e.location_name ? ` | place ${quote(e.location_name)}` : '',
              e.country_code ? ` | country ${e.country_code}` : '',
            ].join(''),
          )
        : ['- none']),
      '',
      'Memories (chronological):',
      ...(ctx.moments.length
        ? ctx.moments.map((m, i) =>
            [
              `- Memory ${i + 1} | ${when(m.happened_at, m.happened_time_known)}`,
              m.location_name ? ` | place ${quote(m.location_name)}` : '',
              m.rating != null ? ` | rating ${m.rating}/5` : '',
              m.expense
                ? ` | about expense ${m.expense.category} ${quote(m.expense.description)} ${m.expense.amount} ${m.expense.currency}${m.expense.location_name ? ` at ${quote(m.expense.location_name)}` : ''}`
                : '',
              m.text.trim() ? ` | note ${quote(m.text)}` : '',
            ].join(''),
          )
        : ['- none']),
    ];
    return lines.filter((l) => l !== null).join('\n');
  }

  /** Bytes of a signed read URL, or null when it can't be fetched. */
  private async download(url: string): Promise<Buffer | null> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return null;
      const buffer = Buffer.from(await res.arrayBuffer());
      return buffer.length > MAX_PHOTO_BYTES ? null : buffer;
    } catch (err) {
      this.logger.warn(
        `Could not download a trip photo: ${(err as Error)?.message}`,
      );
      return null;
    }
  }

  /** One story per trip: nobody may silently replace the link to an entry written by someone else. */
  private async assertMayWriteStory(
    tripId: number,
    userId: number,
  ): Promise<void> {
    const trip = await this.prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: { journal_entry: { select: { user_id: true } } },
    });
    if (trip.journal_entry && trip.journal_entry.user_id !== userId) {
      throw new BadRequestException({
        code: 'TRIP_STORY_ALREADY_WRITTEN',
        message: 'Someone else already wrote the story of this trip',
      });
    }
  }

  /** Copies an UploadedFile from R2 into the local journal uploads and returns its /uploads/blog URL. */
  private async copyToBlog(uploadedFileId: number): Promise<string> {
    const file = await this.prisma.uploadedFile.findUnique({
      where: { id: uploadedFileId },
    });
    const buffer =
      file &&
      (await this.download(
        await this.storage.createPresignedGetUrl(file.file_key, 300),
      ));
    if (!file || !buffer) {
      throw new ServiceUnavailableException({
        code: 'TRIP_STORY_PHOTO_UNAVAILABLE',
        message: 'A trip photo could not be read',
      });
    }
    return saveBlogImage(buffer, file.mime_type);
  }
}
