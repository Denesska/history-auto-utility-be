import { Injectable, Logger } from '@nestjs/common';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Sharp's callable CommonJS export needs import assignment with esModuleInterop:false.
import sharp = require('sharp');
import {
  StorageService,
  ThumbWidth,
  thumbKey,
} from '../storage/storage.service';

export const THUMB_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];
export const MAX_THUMB_SOURCE_BYTES = 40 * 1024 * 1024;
const THUMB_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export class ThumbSourceTooLargeError extends Error {}

/** Generates WebP thumbnails of uploaded images in R2, at `<original key>__w<w>.webp`. */
@Injectable()
export class ThumbnailService {
  private readonly logger = new Logger(ThumbnailService.name);
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(private readonly storage: StorageService) {}

  /** Makes sure the thumbnail exists (generating it once even for parallel callers) and returns its key. */
  async ensureThumb(fileKey: string, width: ThumbWidth): Promise<string> {
    const key = thumbKey(fileKey, width);
    let job = this.inflight.get(key);
    if (!job) {
      job = this.generate(fileKey, key, width).finally(() =>
        this.inflight.delete(key),
      );
      this.inflight.set(key, job);
    }
    await job;
    return key;
  }

  /** Fire-and-forget generation of the thumbnails lists use (480, 960); never throws. */
  prewarm(fileKey: string): void {
    for (const w of [480, 960] as const) {
      this.ensureThumb(fileKey, w).catch((err) =>
        this.logger.warn(
          `Thumbnail ${w} for ${fileKey} failed: ${(err as Error).message}`,
        ),
      );
    }
  }

  private async generate(
    fileKey: string,
    key: string,
    width: number,
  ): Promise<void> {
    if (await this.storage.objectExists(key)) return;
    if ((await this.storage.getObjectSize(fileKey)) > MAX_THUMB_SOURCE_BYTES)
      throw new ThumbSourceTooLargeError();
    const original = await this.storage.getObjectBuffer(fileKey);
    const thumb = await sharp(original)
      .rotate()
      .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
    await this.storage.putObject(key, thumb, 'image/webp', THUMB_CACHE_CONTROL);
  }
}
