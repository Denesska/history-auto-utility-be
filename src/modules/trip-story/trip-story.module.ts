import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { BlogModule } from '../blog/blog.module';
import { StorageModule } from '../storage/storage.module';
import { TripModule } from '../trip/trip.module';
import { TripStoryController } from './trip-story.controller';
import { TripStoryService } from './trip-story.service';

@Module({
  imports: [PrismaModule, StorageModule, TripModule, BlogModule],
  controllers: [TripStoryController],
  providers: [TripStoryService],
})
export class TripStoryModule {}
