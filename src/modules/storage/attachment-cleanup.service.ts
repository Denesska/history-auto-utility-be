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
  async removeFor(
    contextTypes: ContextType[],
    contextIds: number[],
  ): Promise<void> {
    if (contextIds.length === 0) return;
    try {
      const files = await this.prisma.uploadedFile.findMany({
        where: {
          context_type: { in: contextTypes },
          context_id: { in: contextIds },
          status: { not: 'DELETED' },
        },
        select: { id: true, file_key: true },
      });
      // One by one: mirrored rows of the same object must see each other's state.
      for (const file of files) await this.remove(file);
    } catch (err) {
      this.logger.error(
        `Could not look up attachments to remove: ${(err as Error).message}`,
      );
    }
  }

  private async remove(file: { id: number; file_key: string }): Promise<void> {
    try {
      if (
        (await this.prisma.document.count({
          where: { file_url: file.file_key },
        })) > 0
      )
        return;
      // A mirrored receipt (trip expense <-> Istoric refuel) shares its object with the other side's row.
      const shared = await this.prisma.uploadedFile.count({
        where: {
          file_key: file.file_key,
          id: { not: file.id },
          status: { not: 'DELETED' },
        },
      });
      if (shared === 0) await this.storage.deleteObject(file.file_key);
      await this.prisma.uploadedFile.update({
        where: { id: file.id },
        data: { status: 'DELETED', deleted_at: new Date() },
      });
    } catch (err) {
      this.logger.error(
        `Could not remove attachment ${file.id}: ${(err as Error).message}`,
      );
    }
  }
}
