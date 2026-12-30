import { Injectable, Logger } from '@nestjs/common';
import { UploadedFile } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Keeps a trip FUEL expense's receipt photos and its linked Istoric refuel's photos the same set.
 * A mirrored photo is a second `uploaded_files` row (context 'trip_expense' <-> 'maintenance') that points at the
 * SAME stored object (`file_key`) — no file copy. The object is deleted only when its last live row goes
 * (see AttachmentCleanupService and UploadService.deleteFile).
 */
@Injectable()
export class AttachmentMirrorService {
  private readonly logger = new Logger(AttachmentMirrorService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Call after a file was confirmed: gives the linked counterpart (if any) its own row for the same object. Never throws. */
  async mirrorConfirmed(file: UploadedFile): Promise<void> {
    if (file.context_id == null) return;
    try {
      const target = await this.counterpart(file.context_type, file.context_id);
      if (target) await this.createRow(file, target.type, target.id);
    } catch (err) {
      this.logger.error(
        `Could not mirror attachment ${file.id}: ${(err as Error).message}`,
      );
    }
  }

  /** Link just created: copies the rows `fromType/fromId` already has to `toType/toId`. Never throws. */
  async copyAll(
    fromType: 'trip_expense' | 'maintenance',
    fromId: number,
    toType: 'trip_expense' | 'maintenance',
    toId: number,
  ): Promise<void> {
    try {
      const files = await this.prisma.uploadedFile.findMany({
        where: {
          context_type: fromType,
          context_id: fromId,
          status: 'UPLOADED',
        },
      });
      for (const file of files) await this.createRow(file, toType, toId);
    } catch (err) {
      this.logger.error(
        `Could not copy attachments ${fromType}#${fromId} -> ${toType}#${toId}: ${(err as Error).message}`,
      );
    }
  }

  private async counterpart(
    contextType: string,
    contextId: number,
  ): Promise<{ type: 'trip_expense' | 'maintenance'; id: number } | null> {
    if (contextType === 'trip_expense') {
      const e = await this.prisma.tripExpense.findUnique({
        where: { id: contextId },
        select: { maintenance_record_id: true },
      });
      return e?.maintenance_record_id != null
        ? { type: 'maintenance', id: e.maintenance_record_id }
        : null;
    }
    if (contextType === 'maintenance') {
      const e = await this.prisma.tripExpense.findUnique({
        where: { maintenance_record_id: contextId },
        select: { id: true },
      });
      return e ? { type: 'trip_expense', id: e.id } : null;
    }
    return null;
  }

  private async createRow(
    file: UploadedFile,
    type: string,
    id: number,
  ): Promise<void> {
    const exists = await this.prisma.uploadedFile.findFirst({
      where: {
        file_key: file.file_key,
        context_type: type,
        context_id: id,
        status: { not: 'DELETED' },
      },
      select: { id: true },
    });
    if (exists) return;
    await this.prisma.uploadedFile.create({
      data: {
        user_id: file.user_id,
        context_type: type,
        context_id: id,
        original_file_name: file.original_file_name,
        file_key: file.file_key,
        mime_type: file.mime_type,
        size: file.size,
        status: 'UPLOADED',
        uploaded_at: file.uploaded_at ?? new Date(),
      },
    });
  }
}
