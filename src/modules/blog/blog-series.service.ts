import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BlogAccessService } from './blog-access.service';
import { BlogSeriesDto, CreateBlogSeriesDto } from './dto/blog-series.dto';

const INCLUDE = {
  entries: { select: { date: true }, orderBy: { date: 'desc' } },
} satisfies Prisma.BlogSeriesInclude;

type SeriesWithEntries = Prisma.BlogSeriesGetPayload<{
  include: typeof INCLUDE;
}>;

@Injectable()
export class BlogSeriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
  ) {}

  async list(userId: number, carId?: number): Promise<BlogSeriesDto[]> {
    const rows = await this.prisma.blogSeries.findMany({
      where: { user_id: userId, ...(carId != null ? { car_id: carId } : {}) },
      include: INCLUDE,
      orderBy: { updated_at: 'desc' },
    });
    return rows.map((r) => this.toDto(r));
  }

  async create(
    userId: number,
    dto: CreateBlogSeriesDto,
  ): Promise<BlogSeriesDto> {
    await this.access.assertCarAccess(dto.car_id, userId);
    const row = await this.prisma.blogSeries.create({
      data: { user_id: userId, car_id: dto.car_id, title: dto.title },
      include: INCLUDE,
    });
    return this.toDto(row);
  }

  async rename(
    id: number,
    userId: number,
    title: string,
  ): Promise<BlogSeriesDto> {
    await this.access.assertSeries(id, userId);
    return this.toDto(
      await this.prisma.blogSeries.update({
        where: { id },
        data: { title },
        include: INCLUDE,
      }),
    );
  }

  /** The entries stay; they just stop being part of a series. */
  async remove(id: number, userId: number): Promise<void> {
    await this.access.assertSeries(id, userId);
    await this.prisma.blogSeries.delete({ where: { id } });
  }

  private toDto(row: SeriesWithEntries): BlogSeriesDto {
    return {
      id: row.id,
      car_id: row.car_id,
      title: row.title,
      entry_count: row.entries.length,
      last_entry_date: row.entries[0]?.date.toISOString() ?? null,
    };
  }
}
