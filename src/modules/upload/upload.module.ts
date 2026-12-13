import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { CarAccessModule } from '../car-access/car-access.module';
import { UploadService } from './upload.service';
import { ThumbnailService } from './thumbnail.service';
import { UploadController } from './upload.controller';

@Module({
  imports: [StorageModule, PrismaModule, CarAccessModule],
  providers: [UploadService, ThumbnailService],
  controllers: [UploadController],
  exports: [UploadService],
})
export class UploadModule {}
