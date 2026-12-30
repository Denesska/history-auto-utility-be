import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BlogSeries } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** Ownership checks shared by the entry, series and assistant services. */
@Injectable()
export class BlogAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertCarAccess(carId: number, userId: number): Promise<void> {
    const car = await this.prisma.car.findFirst({ where: { id: carId } });
    if (!car) throw new NotFoundException(`Car ${carId} not found`);
    if (car.user_id === userId) return;
    const access = await this.prisma.carUserAccess.findFirst({
      where: { car_id: carId, user_id: userId },
    });
    if (!access)
      throw new BadRequestException(`You do not have access to car ${carId}`);
  }

  /** The user's own series; with `carId`, also checks it is about that car. */
  async assertSeries(
    seriesId: number,
    userId: number,
    carId?: number | null,
  ): Promise<BlogSeries> {
    const series = await this.prisma.blogSeries.findFirst({
      where: { id: seriesId, user_id: userId },
    });
    if (!series) throw new NotFoundException(`Series ${seriesId} not found`);
    if (carId !== undefined && series.car_id !== carId) {
      throw new BadRequestException('The series belongs to another car');
    }
    return series;
  }
}
