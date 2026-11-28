import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { ContextType } from '../upload/dto/request-upload.dto';
import { StorageService } from './storage.service';

/**
 * Removes the R2 objects uploaded for records that no longer exist (`uploaded_files` is keyed by
 * context type and id, with no foreign key, so nothing cascades to it).
 */
@Injectable()
export class AttachmentCleanupService {
  private readonly logger = new Logger(AttachmentCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Call AFTER the records were deleted. Never throws: a file that could not be removed keeps its
   * row un-deleted, so account deletion still finds it.
   */
  async removeFor(contextTypes: ContextType[], contextIds: number[]): Promise<void> {
    if (contextIds.length === 0) return;
    try {
      const files = await this.prisma.uploadedFile.findMany({
        where: { context_type: { in: contextTypes }, context_id: { in: contextIds }, status: { not: 'DELETED' } },
        select: { id: true, file_key: true },
      });
      await Promise.all(files.map(file => this.remove(file)));
    } catch (err) {
      this.logger.error(`Could not look up attachments to remove: ${(err as Error).message}`);
    }
  }

  private async remove(file: { id: number; file_key: string }): Promise<void> {
    try {
      if ((await this.prisma.document.count({ where: { file_url: file.file_key } })) > 0) return;
      await this.storage.deleteObject(file.file_key);
      await this.prisma.uploadedFile.update({
        where: { id: file.id },
        data: { status: 'DELETED', deleted_at: new Date() },
      });
    } catch (err) {
      this.logger.error(`Could not remove attachment ${file.id}: ${(err as Error).message}`);
    }
  }
}
