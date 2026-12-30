import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AttachmentCleanupService } from './attachment-cleanup.service';
import { AttachmentMirrorService } from './attachment-mirror.service';
import { LocalUploadService } from './local-upload.service';
import { StorageService } from './storage.service';

@Module({
  imports: [PrismaModule],
  providers: [
    StorageService,
    LocalUploadService,
    AttachmentCleanupService,
    AttachmentMirrorService,
  ],
  exports: [
    StorageService,
    LocalUploadService,
    AttachmentCleanupService,
    AttachmentMirrorService,
  ],
})
export class StorageModule {}
