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
import {
  StorageService,
  THUMB_WIDTHS,
  ThumbWidth,
} from '../storage/storage.service';
import {
  MAX_THUMB_SOURCE_BYTES,
  THUMB_MIME_TYPES,
  ThumbSourceTooLargeError,
  ThumbnailService,
} from './thumbnail.service';
import { AttachmentMirrorService } from '../storage/attachment-mirror.service';
import { CarAccessService } from '../car-access/car-access.service';
import {
  ALLOWED_MIME_TYPES,
  ContextType,
  MAX_IMAGE_SIZE,
  MAX_PDF_SIZE,
  RequestUploadDto,
} from './dto/request-upload.dto';
import {
  assertOtherFile,
  isAttachmentOnly,
  OTHER_DOCUMENT_TYPE,
} from './document-upload.rules';
import { canAccessCarlessDocument } from '../document/document-access';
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
    private readonly mirror: AttachmentMirrorService,
    config: ConfigService,
  ) {
    this.expiresIn = Number(
      config.get<string>('R2_SIGNED_URL_EXPIRY') ?? '3600',
    );
  }

  async requestUpload(
    userId: number,
    dto: RequestUploadDto,
  ): Promise<UploadResponseDto> {
    const documentType = await this.assertContextAccess(
      userId,
      dto.contextType,
      dto.contextId,
    );
    this.validateFile(
      documentType,
      dto.mimeType,
      dto.originalFileName,
      dto.size,
    );
    await this.assertMayAttach(userId, dto.contextType, dto.contextId);

    const safeFileName = this.sanitizeFileName(dto.originalFileName);
    const fileKey = this.buildKey(
      userId,
      dto.contextType,
      dto.contextId,
      safeFileName,
    );

    const uploadUrl = await this.storage.createPresignedPutUrl(
      fileKey,
      dto.mimeType,
      this.expiresIn,
    );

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

  async confirmUpload(
    userId: number,
    fileId: number,
  ): Promise<ConfirmUploadResponseDto> {
    const record = await this.findOwnedRecord(userId, fileId);

    if (record.status === 'UPLOADED') {
      return {
        fileId: record.id,
        fileKey: record.file_key,
        uploadedAt: record.uploaded_at!.toISOString(),
      };
    }

    // Checked again here: confirming is what links the file, and access may have changed since the request.
    const documentType = await this.assertContextAccess(
      userId,
      record.context_type as ContextType,
      record.context_id,
    );
    await this.assertMayAttach(
      userId,
      record.context_type as ContextType,
      record.context_id,
    );

    // The declared size is only the client's word (the presigned PUT does not enforce it).
    const size =
      record.context_type === 'document'
        ? await this.assertStoredDocumentFile(record, documentType)
        : record.size;

    const now = new Date();
    const updated = await this.prisma.uploadedFile.update({
      where: { id: fileId },
      data: { status: 'UPLOADED', uploaded_at: now, size },
    });

    // Link back to the owning entity so its file_url always points to R2
    if (record.context_type === 'document' && record.context_id != null) {
      await this.prisma.document.update({
        where: { id: record.context_id },
        data: {
          file_url: record.file_key,
          file_name: record.original_file_name,
          file_size: size,
        },
      });
    }

    // Receipt of a trip FUEL expense <-> photo of its Istoric refuel: the other side shows it too.
    await this.mirror.mirrorConfirmed(updated);

    // Lists show thumbnails, so have them ready before the first list is opened.
    if (THUMB_MIME_TYPES.includes(updated.mime_type))
      this.thumbnails.prewarm(updated.file_key);

    return {
      fileId: updated.id,
      fileKey: updated.file_key,
      uploadedAt: updated.uploaded_at!.toISOString(),
    };
  }

  async getReadUrl(
    userId: number,
    fileId: number,
    download = false,
  ): Promise<ReadUrlResponseDto> {
    const record = await this.findReadableRecord(userId, fileId);
    const readUrl = await this.storage.createPresignedGetUrl(
      record.file_key,
      this.expiresIn,
      download || isAttachmentOnly(record.original_file_name)
        ? record.original_file_name
        : undefined,
    );
    return { readUrl, expiresIn: this.expiresIn };
  }

  /**
   * Signed URL of the file's thumbnail (generated on first use). Same access rule as getReadUrl.
   * 415 for non-images, 413 when the original is too large to process.
   */
  async getThumbUrl(
    userId: number,
    fileId: number,
    width: number,
  ): Promise<string> {
    const record = await this.findReadableRecord(userId, fileId);
    if (!THUMB_MIME_TYPES.includes(record.mime_type)) {
      throw new UnsupportedMediaTypeException(
        'Thumbnails are only available for images',
      );
    }
    if (!(THUMB_WIDTHS as readonly number[]).includes(width)) {
      throw new BadRequestException(
        `w must be one of ${THUMB_WIDTHS.join(', ')}`,
      );
    }
    try {
      const key = await this.thumbnails.ensureThumb(
        record.file_key,
        width as ThumbWidth,
      );
      return await this.storage.createPresignedGetUrl(key, this.expiresIn);
    } catch (err) {
      if (err instanceof ThumbSourceTooLargeError) {
        throw new PayloadTooLargeException(
          `Image larger than ${MAX_THUMB_SOURCE_BYTES / 1024 / 1024} MB`,
        );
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
      if (await this.storage.objectExists(key))
        return await this.storage.createPresignedGetUrl(key, this.expiresIn);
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

  async getFilesForContext(
    userId: number,
    contextType: ContextType,
    contextId: number,
  ): Promise<ContextFileDto[]> {
    if (contextType === 'document')
      await this.assertNotSomeoneElsesCarless(userId, contextId);
    // Trip receipts / memory photos are shared with everyone who can open the trip, not only their uploader.
    const sharedContext =
      this.isTripContext(contextType) &&
      (await this.canAccessContext(userId, contextType, contextId));
    const records = await this.prisma.uploadedFile.findMany({
      where: {
        ...(sharedContext ? {} : { user_id: userId }),
        context_type: contextType,
        context_id: contextId,
        status: 'UPLOADED',
      },
      orderBy: { created_at: 'asc' },
    });
    return records.map((r) => ({
      fileId: r.id,
      fileKey: r.file_key,
      fileName: r.original_file_name,
      mimeType: r.mime_type,
      size: r.size,
    }));
  }

  async deleteFile(userId: number, fileId: number): Promise<void> {
    const record = await this.findOwnedRecord(userId, fileId);

    // Rows sharing the object are the mirrors of this photo (trip expense <-> Istoric refuel): they go with it.
    const mirrors = await this.prisma.uploadedFile.findMany({
      where: { file_key: record.file_key, status: { not: 'DELETED' } },
      select: { id: true },
    });
    await this.storage.deleteObject(record.file_key);

    // Drop the owning entity's reference too, or it keeps advertising a file that
    // is no longer in the bucket (a download link that 404s).
    if (record.context_type === 'document' && record.context_id != null) {
      await this.prisma.document.updateMany({
        where: { id: record.context_id, file_url: record.file_key },
        data: { file_url: null, file_name: null, file_size: null },
      });
    }

    await this.prisma.uploadedFile.updateMany({
      where: { id: { in: [fileId, ...mirrors.map((m) => m.id)] } },
      data: { status: 'DELETED', deleted_at: new Date() },
    });
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * A file may only be attached to a record the user can access: documents, maintenance records, trip expenses and trip moments
   * follow their car's access rule, journal entries belong to their author. Without a context id
   * the upload is linked to nothing. Not Found for "no access" too, so ids can't be probed.
   * For a document, returns its document_type (it decides which files it accepts).
   */
  private async assertContextAccess(
    userId: number,
    contextType: ContextType,
    contextId?: number | null,
  ): Promise<string | undefined> {
    if (contextId == null) return;
    const notFound = () => new NotFoundException('Upload target not found');

    if (contextType === 'journal') {
      const entry = await this.prisma.blogEntry.findFirst({
        where: { id: contextId, user_id: userId },
        select: { id: true },
      });
      if (!entry) throw notFound();
      return;
    }

    let carId: number | undefined;
    let tripId: number | undefined;
    let documentType: string | undefined;
    if (contextType === 'car') {
      carId = contextId;
    } else if (contextType === 'document') {
      const document = await this.prisma.document.findUnique({
        where: { id: contextId },
        select: { car_id: true, user_id: true, document_type: true },
      });
      if (document && document.car_id == null) {
        if (!canAccessCarlessDocument(document, userId)) throw notFound();
        return document.document_type;
      }
      carId = document?.car_id ?? undefined;
      documentType = document?.document_type;
    } else if (
      contextType === 'maintenance' ||
      contextType === 'maintenance_invoice'
    ) {
      carId = (
        await this.prisma.maintenanceRecord.findUnique({
          where: { id: contextId },
          select: { car_id: true },
        })
      )?.car_id;
    } else if (contextType === 'trip_expense') {
      const trip = (
        await this.prisma.tripExpense.findUnique({
          where: { id: contextId },
          select: { trip: { select: { id: true, car_id: true } } },
        })
      )?.trip;
      carId = trip?.car_id;
      tripId = trip?.id;
    } else if (contextType === 'trip_moment') {
      const trip = (
        await this.prisma.tripMoment.findUnique({
          where: { id: contextId },
          select: { trip: { select: { id: true, car_id: true } } },
        })
      )?.trip;
      carId = trip?.car_id;
      tripId = trip?.id;
    }
    // Also covers context types that have no record behind them yet ('inspection').
    if (carId == null) throw notFound();

    try {
      await this.carAccess.assertHasAccess(carId, userId);
    } catch {
      // Trip contexts are also open to users the trip was shared with (accepted TripUserAccess), without car access.
      const shared =
        tripId != null &&
        (await this.prisma.tripUserAccess.findFirst({
          where: {
            trip_id: tripId,
            user_id: userId,
            accepted_at: { not: null },
          },
          select: { id: true },
        }));
      if (!shared) throw notFound();
    }
    return documentType;
  }

  /**
   * Checks the object that actually reached the bucket against the document's limit and returns its
   * real size. Too large: the object is removed and the upload row closed.
   */
  private async assertStoredDocumentFile(
    record: {
      id: number;
      file_key: string;
      mime_type: string;
      original_file_name: string;
    },
    documentType: string | undefined,
  ): Promise<number> {
    if (!(await this.storage.objectExists(record.file_key))) {
      throw new BadRequestException('The file has not been uploaded');
    }
    const size = await this.storage.getObjectSize(record.file_key);
    try {
      this.validateFile(
        documentType,
        record.mime_type,
        record.original_file_name,
        size,
      );
    } catch (err) {
      await this.storage.deleteObject(record.file_key);
      await this.prisma.uploadedFile.update({
        where: { id: record.id },
        data: { status: 'DELETED', deleted_at: new Date() },
      });
      throw err;
    }
    return size;
  }

  /** Adding a photo changes a trip memory, which only its author may do (everyone on the trip still sees them). */
  private async assertMayAttach(
    userId: number,
    contextType: ContextType,
    contextId?: number | null,
  ): Promise<void> {
    if (contextType !== 'trip_moment' || contextId == null) return;
    const moment = await this.prisma.tripMoment.findUnique({
      where: { id: contextId },
      select: { user_id: true },
    });
    if (moment && moment.user_id !== userId) {
      throw new ForbiddenException({
        code: 'TRIP_MOMENT_EDIT_FORBIDDEN',
        message: 'Only its author can edit this memory',
      });
    }
  }

  private isTripContext(contextType: ContextType): boolean {
    return contextType === 'trip_expense' || contextType === 'trip_moment';
  }

  private async canAccessContext(
    userId: number,
    contextType: ContextType,
    contextId: number,
  ): Promise<boolean> {
    try {
      await this.assertContextAccess(userId, contextType, contextId);
      return true;
    } catch {
      return false;
    }
  }

  /** Own file, or (trip receipts/memory photos only) a file of a trip the user can open. Deleting stays owner-only. */
  private async findReadableRecord(userId: number, fileId: number) {
    const record = await this.prisma.uploadedFile.findUnique({
      where: { id: fileId },
    });
    if (!record || record.status === 'DELETED')
      throw new NotFoundException('File not found');
    await this.assertRecordNotHidden(userId, record);
    if (record.user_id === userId) return record;
    const contextType = record.context_type as ContextType;
    if (
      record.context_id != null &&
      this.isTripContext(contextType) &&
      (await this.canAccessContext(userId, contextType, record.context_id))
    ) {
      return record;
    }
    throw new ForbiddenException('Access denied');
  }

  private async findOwnedRecord(userId: number, fileId: number) {
    const record = await this.prisma.uploadedFile.findUnique({
      where: { id: fileId },
    });
    if (!record || record.status === 'DELETED')
      throw new NotFoundException('File not found');
    await this.assertRecordNotHidden(userId, record);
    if (record.user_id !== userId)
      throw new ForbiddenException('Access denied');
    return record;
  }

  private async assertRecordNotHidden(
    userId: number,
    record: { context_type: string; context_id: number | null },
  ): Promise<void> {
    if (record.context_type === 'document' && record.context_id != null)
      await this.assertNotSomeoneElsesCarless(userId, record.context_id);
  }

  /**
   * Having uploaded a file is not enough once its document has no car: someone the car was shared
   * with may have uploaded it, and in the business context those documents don't exist.
   */
  private async assertNotSomeoneElsesCarless(
    userId: number,
    documentId: number,
  ): Promise<void> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { car_id: true, user_id: true },
    });
    if (
      document &&
      document.car_id == null &&
      !canAccessCarlessDocument(document, userId)
    ) {
      throw new NotFoundException('File not found');
    }
  }

  private validateFile(
    documentType: string | undefined,
    mimeType: string,
    fileName: string,
    size: number,
  ): void {
    if (documentType === OTHER_DOCUMENT_TYPE) {
      assertOtherFile(mimeType, fileName, size);
      return;
    }
    if (!ALLOWED_MIME_TYPES.includes(mimeType as any)) {
      throw new BadRequestException(`Unsupported MIME type: ${mimeType}`);
    }
    const maxSize =
      mimeType === 'application/pdf' ? MAX_PDF_SIZE : MAX_IMAGE_SIZE;
    if (size > maxSize) {
      const mb = (maxSize / 1024 / 1024).toFixed(0);
      throw new BadRequestException(
        `File exceeds maximum allowed size of ${mb} MB`,
      );
    }
  }

  private sanitizeFileName(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9.\-_]/g, '-')
      .replace(/-{2,}/g, '-')
      .slice(0, 100);
  }

  private buildKey(
    userId: number,
    contextType: ContextType,
    contextId: number | undefined,
    safeFileName: string,
  ): string {
    const segment = contextId != null ? contextId.toString() : 'unassigned';
    return `users/${userId}/${contextType}/${segment}/${uuid()}-${safeFileName}`;
  }
}
