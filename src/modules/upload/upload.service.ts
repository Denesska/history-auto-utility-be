import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID as uuid } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService, THUMB_WIDTHS, ThumbWidth } from '../storage/storage.service';
import { MAX_THUMB_SOURCE_BYTES, THUMB_MIME_TYPES, ThumbSourceTooLargeError, ThumbnailService } from './thumbnail.service';
import { CarAccessService } from '../car-access/car-access.service';
import {
  ALLOWED_MIME_TYPES,
  ContextType,
  MAX_IMAGE_SIZE,
  MAX_PDF_SIZE,
  RequestUploadDto,
} from './dto/request-upload.dto';
import {
  ConfirmUploadResponseDto,
  ContextFileDto,
  ReadUrlResponseDto,
  UploadResponseDto,
} from './dto/upload-response.dto';

@Injectable()
export class UploadService {
  private readonly expiresIn: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly carAccess: CarAccessService,
    private readonly thumbnails: ThumbnailService,
    config: ConfigService,
  ) {
    this.expiresIn = Number(config.get<string>('R2_SIGNED_URL_EXPIRY') ?? '3600');
  }

  async requestUpload(userId: number, dto: RequestUploadDto): Promise<UploadResponseDto> {
    this.validateSize(dto.mimeType, dto.size);
    await this.assertContextAccess(userId, dto.contextType, dto.contextId);

    const safeFileName = this.sanitizeFileName(dto.originalFileName);
    const fileKey = this.buildKey(userId, dto.contextType, dto.contextId, safeFileName);

    const uploadUrl = await this.storage.createPresignedPutUrl(fileKey, dto.mimeType, this.expiresIn);

    const record = await this.prisma.uploadedFile.create({
      data: {
        user_id: userId,
        context_type: dto.contextType,
        context_id: dto.contextId ?? null,
        original_file_name: dto.originalFileName,
        file_key: fileKey,
        mime_type: dto.mimeType,
        size: dto.size,
        status: 'PENDING',
      },
    });

    return { fileId: record.id, fileKey, uploadUrl, expiresIn: this.expiresIn };
  }

  async confirmUpload(userId: number, fileId: number): Promise<ConfirmUploadResponseDto> {
    const record = await this.findOwnedRecord(userId, fileId);

    if (record.status === 'UPLOADED') {
      return {
        fileId: record.id,
        fileKey: record.file_key,
        uploadedAt: record.uploaded_at!.toISOString(),
      };
    }

    // Checked again here: confirming is what links the file, and access may have changed since the request.
    await this.assertContextAccess(userId, record.context_type as ContextType, record.context_id);

    const now = new Date();
    const updated = await this.prisma.uploadedFile.update({
      where: { id: fileId },
      data: { status: 'UPLOADED', uploaded_at: now },
    });

    // Link back to the owning entity so its file_url always points to R2
    if (record.context_type === 'document' && record.context_id != null) {
      await this.prisma.document.update({
        where: { id: record.context_id },
        data: {
          file_url: record.file_key,
          file_name: record.original_file_name,
          file_size: record.size,
        },
      });
    }

    // Lists show thumbnails, so have them ready before the first list is opened.
    if (THUMB_MIME_TYPES.includes(updated.mime_type)) this.thumbnails.prewarm(updated.file_key);

    return {
      fileId: updated.id,
      fileKey: updated.file_key,
      uploadedAt: updated.uploaded_at!.toISOString(),
    };
  }

  async getReadUrl(userId: number, fileId: number, download = false): Promise<ReadUrlResponseDto> {
    const record = await this.findOwnedRecord(userId, fileId);
    const readUrl = await this.storage.createPresignedGetUrl(
      record.file_key,
      this.expiresIn,
      download ? record.original_file_name : undefined,
    );
    return { readUrl, expiresIn: this.expiresIn };
  }

  /**
   * Signed URL of the file's thumbnail (generated on first use). Same access rule as getReadUrl.
   * 415 for non-images, 413 when the original is too large to process.
   */
  async getThumbUrl(userId: number, fileId: number, width: number): Promise<string> {
    const record = await this.findOwnedRecord(userId, fileId);
    if (!THUMB_MIME_TYPES.includes(record.mime_type)) {
      throw new UnsupportedMediaTypeException('Thumbnails are only available for images');
    }
    if (!(THUMB_WIDTHS as readonly number[]).includes(width)) {
      throw new BadRequestException(`w must be one of ${THUMB_WIDTHS.join(', ')}`);
    }
    try {
      const key = await this.thumbnails.ensureThumb(record.file_key, width as ThumbWidth);
      return await this.storage.createPresignedGetUrl(key, this.expiresIn);
    } catch (err) {
      if (err instanceof ThumbSourceTooLargeError) {
        throw new PayloadTooLargeException(`Image larger than ${MAX_THUMB_SOURCE_BYTES / 1024 / 1024} MB`);
      }
      throw err;
    }
  }

  /**
   * Signed URL of the 480 px thumbnail if it already exists, else the original's signed URL
   * (and a background generation is started so the next load is small). For list payloads
   * that go straight into <img src>; never slow or fails.
   */
  async createThumbUrlForKey(fileKey: string): Promise<string> {
    try {
      const key = `${fileKey}__w480.webp`;
      if (await this.storage.objectExists(key)) return await this.storage.createPresignedGetUrl(key, this.expiresIn);
      this.thumbnails.prewarm(fileKey);
    } catch {
      // fall through to the original
    }
    return this.storage.createPresignedGetUrl(fileKey, this.expiresIn);
  }

  // For callers that already own/scoped the file lookup themselves (e.g. a
  // maintenance-record list query filtered by user_id) and just need a signed
  // URL for a known key, skipping the per-file ownership round trip above.
  async createReadUrlForKey(fileKey: string): Promise<string> {
    return this.storage.createPresignedGetUrl(fileKey, this.expiresIn);
  }

  async getFilesForContext(userId: number, contextType: ContextType, contextId: number): Promise<ContextFileDto[]> {
    const records = await this.prisma.uploadedFile.findMany({
      where: { user_id: userId, context_type: contextType, context_id: contextId, status: 'UPLOADED' },
      orderBy: { created_at: 'asc' },
    });
    return records.map(r => ({
      fileId: r.id,
      fileKey: r.file_key,
      fileName: r.original_file_name,
      mimeType: r.mime_type,
      size: r.size,
    }));
  }

  async deleteFile(userId: number, fileId: number): Promise<void> {
    const record = await this.findOwnedRecord(userId, fileId);

    await this.storage.deleteObject(record.file_key);

    // Drop the owning entity's reference too, or it keeps advertising a file that
    // is no longer in the bucket (a download link that 404s).
    if (record.context_type === 'document' && record.context_id != null) {
      await this.prisma.document.updateMany({
        where: { id: record.context_id, file_url: record.file_key },
        data: { file_url: null, file_name: null, file_size: null },
      });
    }

    await this.prisma.uploadedFile.update({
      where: { id: fileId },
      data: { status: 'DELETED', deleted_at: new Date() },
    });
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * A file may only be attached to a record the user can access: documents, maintenance records, trip expenses and trip moments
   * follow their car's access rule, journal entries belong to their author. Without a context id
   * the upload is linked to nothing. Not Found for "no access" too, so ids can't be probed.
   */
  private async assertContextAccess(userId: number, contextType: ContextType, contextId?: number | null): Promise<void> {
    if (contextId == null) return;
    const notFound = () => new NotFoundException('Upload target not found');

    if (contextType === 'journal') {
      const entry = await this.prisma.blogEntry.findFirst({ where: { id: contextId, user_id: userId }, select: { id: true } });
      if (!entry) throw notFound();
      return;
    }

    let carId: number | undefined;
    if (contextType === 'car') {
      carId = contextId;
    } else if (contextType === 'document') {
      carId = (await this.prisma.document.findUnique({ where: { id: contextId }, select: { car_id: true } }))?.car_id;
    } else if (contextType === 'maintenance' || contextType === 'maintenance_invoice') {
      carId = (await this.prisma.maintenanceRecord.findUnique({ where: { id: contextId }, select: { car_id: true } }))?.car_id;
    } else if (contextType === 'trip_expense') {
      carId = (await this.prisma.tripExpense.findUnique({ where: { id: contextId }, select: { trip: { select: { car_id: true } } } }))?.trip.car_id;
    } else if (contextType === 'trip_moment') {
      carId = (await this.prisma.tripMoment.findUnique({ where: { id: contextId }, select: { trip: { select: { car_id: true } } } }))?.trip.car_id;
    }
    // Also covers context types that have no record behind them yet ('inspection').
    if (carId == null) throw notFound();

    try {
      await this.carAccess.assertHasAccess(carId, userId);
    } catch {
      throw notFound();
    }
  }

  private async findOwnedRecord(userId: number, fileId: number) {
    const record = await this.prisma.uploadedFile.findUnique({ where: { id: fileId } });
    if (!record || record.status === 'DELETED') throw new NotFoundException('File not found');
    if (record.user_id !== userId) throw new ForbiddenException('Access denied');
    return record;
  }

  private validateSize(mimeType: string, size: number): void {
    if (!ALLOWED_MIME_TYPES.includes(mimeType as any)) {
      throw new BadRequestException(`Unsupported MIME type: ${mimeType}`);
    }
    const maxSize = mimeType === 'application/pdf' ? MAX_PDF_SIZE : MAX_IMAGE_SIZE;
    if (size > maxSize) {
      const mb = (maxSize / 1024 / 1024).toFixed(0);
      throw new BadRequestException(`File exceeds maximum allowed size of ${mb} MB`);
    }
  }

  private sanitizeFileName(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9.\-_]/g, '-')
      .replace(/-{2,}/g, '-')
      .slice(0, 100);
  }

  private buildKey(userId: number, contextType: ContextType, contextId: number | undefined, safeFileName: string): string {
    const segment = contextId != null ? contextId.toString() : 'unassigned';
    return `users/${userId}/${contextType}/${segment}/${uuid()}-${safeFileName}`;
  }
}
