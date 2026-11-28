import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocalUploadService } from './local-upload.service';
import { StorageService } from './storage.service';

@Module({
  imports: [PrismaModule],
  providers: [StorageService, LocalUploadService],
  exports: [StorageService, LocalUploadService],
})
export class StorageModule {}
