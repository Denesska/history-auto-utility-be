import { BadRequestException, Injectable } from '@nestjs/common';
import { Part } from '@google/genai';
import { PrismaService } from '../../../prisma/prisma.service';
import { BlogCategory } from '../enum/blog-category.enum';
import { BlogStatus } from '../enum/blog-status.enum';
import { VehicleEntryCategory } from '../enum/vehicle-entry-category.enum';
import {
  JournalAssistDto,
  JournalAssistResultDto,
  JournalTextChangeDto,
} from '../dto/journal-assist.dto';
import {
  applyCorrections,
  applyPlacements,
  blocksToDoc,
  DocNode,
  excerptOf,
  GeneratedBlock,
  imagesIn,
  isMinorEdit,
  mergePhotos,
  PhotoRef,
  Placement,
  plainText,
  samePhoto,
  TextBlock,
  textBlocks,
  textOnlyBlocks,
  toUploadPath,
} from '../journal-document.util';
import { BlogAccessService } from '../blog-access.service';
import { JournalAiClient, MAX_AI_PHOTOS } from './journal-ai.client';
import {
  CORRECT_PROMPT,
  CORRECT_SCHEMA,
  GENERATE_PROMPT,
  GENERATE_SCHEMA,
  LAYOUT_PROMPT,
  LAYOUT_SCHEMA,
} from './journal-ai.prompts';
import { JournalQuotaService } from './journal-quota.service';

const MAX_TEXT_CHARS = 20_000;
const MIN_NOTES_CHARS = 15;
/** Series history sent to the model: the latest parts in detail, older ones as a reminder. */
const HISTORY_ENTRIES = 15;
const DETAILED_ENTRIES = 3;
const DETAILED_CHARS = 1500;
const BRIEF_CHARS = 300;
/** Without a series, the car's latest entries give background. */
const BACKGROUND_ENTRIES = 3;

const quote = (value: string): string =>
  `<<<${value.replace(/<<<|>>>/g, '')}>>>`;

interface Draft {
  title: string;
  doc: DocNode;
}

@Injectable()
export class JournalAssistService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
    private readonly ai: JournalAiClient,
    private readonly quota: JournalQuotaService,
  ) {}

  async assist(
    userId: number,
    dto: JournalAssistDto,
  ): Promise<JournalAssistResultDto> {
    const actions = new Set(dto.actions);
    const draft: Draft = {
      title: dto.title?.trim() ?? '',
      doc: (dto.content_json as unknown as DocNode | undefined) ?? {
        type: 'doc',
        content: [],
      },
    };
    if (draft.doc.type !== 'doc')
      throw new BadRequestException('content_json must be a document');
    const text = plainText(draft.doc);
    if (text.length + draft.title.length > MAX_TEXT_CHARS) {
      throw new BadRequestException({
        code: 'JOURNAL_TEXT_TOO_LONG',
        message: 'Text is too long for the assistant',
      });
    }
    const gallery = (dto.images ?? []).filter((src) => toUploadPath(src));
    const placeable = gallery
      .filter((src) => !dto.cover || !samePhoto(src, dto.cover))
      .map<PhotoRef>((src) => ({ src }));

    let changes: JournalTextChangeDto[] = [];
    let tags: string[] | null = null;
    let category: VehicleEntryCategory | null = null;
    let linked: number[] = [];

    if (actions.has('generate')) {
      const generated = await this.generate(
        userId,
        dto,
        draft,
        gallery,
        placeable,
      );
      draft.title = generated.title;
      draft.doc = generated.doc;
      tags = generated.tags;
      category = generated.category;
      linked = generated.linked;
    } else {
      if (actions.has('correct')) {
        if (!text && !draft.title) {
          throw new BadRequestException({
            code: 'JOURNAL_NOTHING_TO_DO',
            message: 'There is no text to correct',
          });
        }
        changes = await this.correct(userId, draft);
      }
      if (actions.has('layout')) {
        const photos = mergePhotos(imagesIn(draft.doc), placeable);
        if (!photos.length) {
          if (!actions.has('correct')) {
            throw new BadRequestException({
              code: 'JOURNAL_NOTHING_TO_DO',
              message: 'There are no photos to arrange',
            });
          }
        } else {
          draft.doc = await this.layout(userId, draft.doc, photos);
        }
      }
    }

    return {
      title: draft.title,
      content_json: draft.doc as unknown as Record<string, unknown>,
      changes,
      tags,
      vehicle_category: category,
      linked_entry_ids: linked,
      quota: await this.quota.getQuota(userId),
    };
  }

  private async correct(
    userId: number,
    draft: Draft,
  ): Promise<JournalTextChangeDto[]> {
    const blocks = textBlocks(draft.doc);
    const answer = await this.ai.json<{ title?: string; blocks?: TextBlock[] }>(
      {
        feature: 'journal_correct',
        userId,
        parts: [
          {
            text: `${CORRECT_PROMPT}\n\nTitle: ${quote(draft.title)}\nBlocks: ${quote(JSON.stringify(blocks))}`,
          },
        ],
        schema: CORRECT_SCHEMA,
        temperature: 0,
        maxOutputTokens: 16384,
      },
    );
    const { doc, changes } = applyCorrections(draft.doc, answer.blocks ?? []);
    draft.doc = doc;
    const title = answer.title?.trim();
    if (
      draft.title &&
      title &&
      title !== draft.title &&
      isMinorEdit(draft.title, title)
    ) {
      changes.unshift({ before: draft.title, after: title });
      draft.title = title;
    }
    return changes;
  }

  private async layout(
    userId: number,
    doc: DocNode,
    photos: PhotoRef[],
  ): Promise<DocNode> {
    const blocks = textOnlyBlocks(doc).map((block, i) => ({
      block: i,
      type: block.type,
      text: excerptOf(plainText({ type: 'doc', content: [block] }), 400),
    }));
    const parts: Part[] = [
      {
        text: `${LAYOUT_PROMPT}\n\nText blocks: ${quote(JSON.stringify(blocks))}`,
      },
    ];
    parts.push(...(await this.photoParts(photos, (index) => `Photo ${index}`)));
    const answer = await this.ai.json<{ placements?: Placement[] }>({
      feature: 'journal_layout',
      userId,
      parts,
      schema: LAYOUT_SCHEMA,
      temperature: 0,
      maxOutputTokens: 8192,
    });
    return applyPlacements(doc, photos, answer.placements ?? []);
  }

  private async generate(
    userId: number,
    dto: JournalAssistDto,
    draft: Draft,
    gallery: string[],
    placeable: PhotoRef[],
  ) {
    // Whole-post generation exists only for the car journal; personal thoughts are never written by AI.
    if (dto.category !== BlogCategory.VEHICLE || !dto.car_id) {
      throw new BadRequestException({
        code: 'JOURNAL_GENERATION_NOT_ALLOWED',
        message:
          'Post generation is available only for vehicle journal entries',
      });
    }
    const notes = plainText(draft.doc);
    if (`${draft.title} ${notes}`.trim().length < MIN_NOTES_CHARS) {
      throw new BadRequestException({
        code: 'JOURNAL_NOTES_TOO_SHORT',
        message: 'Write a few ideas about what was done',
      });
    }
    await this.access.assertCarAccess(dto.car_id, userId);
    const series = dto.series_id
      ? await this.access.assertSeries(dto.series_id, userId, dto.car_id)
      : null;

    return this.quota.withGeneration(userId, async () => {
      const car = await this.prisma.car.findUniqueOrThrow({
        where: { id: dto.car_id },
        // Deliberately no plate or VIN: the model does not need to identify the owner or the car.
        select: {
          make: true,
          model: true,
          variant: true,
          year: true,
          engine: true,
          fuel_type: true,
        },
      });
      const history = await this.history(userId, dto, series?.id ?? null);
      const photos = mergePhotos(
        imagesIn(draft.doc).filter((p) =>
          placeable.some((q) => samePhoto(p.src, q.src)),
        ),
        placeable,
      );
      const cover = dto.cover
        ? gallery.find((src) => samePhoto(src, dto.cover!))
        : undefined;

      const details = [
        `App language: ${dto.lang || 'ro'}`,
        `Car: ${[car.make, car.model, car.variant, car.year, car.engine, car.fuel_type].filter(Boolean).join(' ')}`,
        dto.date ? `Entry date: ${dto.date.slice(0, 10)}` : null,
        dto.km != null ? `Mileage: ${dto.km} km` : null,
        dto.vehicle_category
          ? `Category chosen by the owner: ${dto.vehicle_category}`
          : null,
        series
          ? `Series: ${quote(series.title)} — this entry continues it`
          : null,
        draft.title ? `Owner's working title: ${quote(draft.title)}` : null,
        `Owner's notes: ${quote(notes || '(only the title)')}`,
        history.length
          ? `Earlier entries ${series ? 'of this series' : 'about this car (background only)'}, oldest first:\n${history
              .map(
                (h) =>
                  `ID ${h.id} | ${h.date}${h.km != null ? ` | ${h.km} km` : ''} | ${quote(h.title)}\n${quote(h.text)}`,
              )
              .join('\n')}`
          : 'There are no earlier entries to refer to.',
      ];
      const parts: Part[] = [
        { text: `${GENERATE_PROMPT}\n\n${details.filter(Boolean).join('\n')}` },
      ];
      parts.push(
        ...(await this.photoParts(
          photos,
          (index) => `Placeable photo ${index}`,
        )),
      );
      if (cover) {
        const part = await this.ai.photoPart(cover);
        if (part)
          parts.push(
            { text: 'Cover photo (shown above the entry, do not place it):' },
            part,
          );
      }

      const answer = await this.ai.json<{
        title?: string;
        blocks?: GeneratedBlock[];
        tags?: string[];
        category?: string;
      }>({
        feature: 'journal_generate',
        userId,
        parts,
        schema: GENERATE_SCHEMA,
        temperature: 0.7,
        maxOutputTokens: 16384,
      });
      const { doc, linkedEntryIds } = blocksToDoc(
        answer.blocks ?? [],
        photos,
        new Set(history.map((h) => h.id)),
      );
      return {
        title: answer.title?.trim().slice(0, 120) || draft.title,
        doc,
        linked: linkedEntryIds,
        tags: [
          ...new Set(
            (answer.tags ?? [])
              .map((t) => t.replace(/[#,]/g, '').trim())
              .filter(Boolean),
          ),
        ].slice(0, 5),
        category: Object.values(VehicleEntryCategory).includes(
          answer.category as VehicleEntryCategory,
        )
          ? (answer.category as VehicleEntryCategory)
          : null,
      };
    });
  }

  /** Only the user's own published entries about this car, up to the date of the one being written. */
  private async history(
    userId: number,
    dto: JournalAssistDto,
    seriesId: number | null,
  ) {
    const entries = await this.prisma.blogEntry.findMany({
      where: {
        user_id: userId,
        car_id: dto.car_id,
        status: BlogStatus.PUBLISHED,
        ...(seriesId ? { series_id: seriesId } : {}),
        ...(dto.entry_id ? { id: { not: dto.entry_id } } : {}),
        ...(dto.date
          ? {
              date: { lte: new Date(`${dto.date.slice(0, 10)}T23:59:59.999Z`) },
            }
          : {}),
      },
      select: {
        id: true,
        title: true,
        date: true,
        km: true,
        content: true,
        content_json: true,
      },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      take: seriesId ? HISTORY_ENTRIES : BACKGROUND_ENTRIES,
    });
    return entries
      .map((e, newestIndex) => ({
        id: e.id,
        title: e.title,
        date: e.date.toISOString().slice(0, 10),
        km: e.km,
        text: excerptOf(
          e.content || plainText(e.content_json as unknown as DocNode | null),
          seriesId && newestIndex < DETAILED_ENTRIES
            ? DETAILED_CHARS
            : BRIEF_CHARS,
        ),
      }))
      .reverse();
  }

  /** Labelled image parts; a label's number is the photo's index in the list. */
  private async photoParts(
    photos: PhotoRef[],
    label: (index: number) => string,
  ): Promise<Part[]> {
    const parts: Part[] = [];
    for (const [index, photo] of photos.slice(0, MAX_AI_PHOTOS).entries()) {
      const part = await this.ai.photoPart(photo.src);
      parts.push({ text: `${label(index)}${part ? ':' : ' (not shown)'}` });
      if (part) parts.push(part);
    }
    if (photos.length > MAX_AI_PHOTOS) {
      parts.push({
        text: `Photos ${MAX_AI_PHOTOS}-${photos.length - 1} exist but are not shown.`,
      });
    }
    return parts;
  }
}
