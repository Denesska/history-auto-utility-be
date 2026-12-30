import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  DeleteObjectCommand,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * `filename` keeps only characters that are safe inside a quoted HTTP header
 * value (for old clients); `filename*` carries the real, possibly non-ASCII
 * name (RFC 5987) and is what every current browser actually uses.
 */
function buildAttachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** Thumbnail widths generated on demand / after upload; keys are `<original key>__w<w>.webp`. */
export const THUMB_WIDTHS = [240, 480, 960] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];
export const thumbKey = (fileKey: string, width: number): string =>
  `${fileKey}__w${width}.webp`;
const IMAGE_KEY_RE = /\.(jpe?g|png|webp|heic|heif)$/i;

@Injectable()
export class StorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly defaultExpiresIn: number;

  constructor(private readonly config: ConfigService) {
    const accountId = config.getOrThrow<string>('R2_ACCOUNT_ID');
    this.bucket = config.getOrThrow<string>('R2_BUCKET_NAME');
    this.defaultExpiresIn = Number(
      config.get<string>('R2_SIGNED_URL_EXPIRY') ?? '3600',
    );

    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.getOrThrow<string>('R2_ACCESS_KEY_ID'),
        secretAccessKey: config.getOrThrow<string>('R2_SECRET_ACCESS_KEY'),
      },
    });
  }

  createPresignedPutUrl(
    key: string,
    mimeType: string,
    expiresIn?: number,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mimeType,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: expiresIn ?? this.defaultExpiresIn,
    });
  }

  /**
   * @param downloadFileName when set, the signed URL carries a
   *   `Content-Disposition: attachment` override, so following it saves the file
   *   under that name instead of rendering it in the browser. This is the only
   *   way to force a real download for a cross-origin object — the HTML
   *   `download` attribute is ignored on another origin.
   */
  createPresignedGetUrl(
    key: string,
    expiresIn?: number,
    downloadFileName?: string,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...(downloadFileName
        ? {
            ResponseContentDisposition:
              buildAttachmentDisposition(downloadFileName),
          }
        : {}),
    });
    return getSignedUrl(this.client, command, {
      expiresIn: expiresIn ?? this.defaultExpiresIn,
    });
  }

  /**
   * Uploads a buffer the backend produced itself, rather than handing the
   * client a presigned URL to upload through. Used for generated files — a
   * sale contract PDF is built server-side and must never make a round trip
   * through the browser, because it carries both parties' personal data.
   */
  async putObject(
    key: string,
    body: Buffer,
    mimeType: string,
    cacheControl?: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: mimeType,
        ...(cacheControl ? { CacheControl: cacheControl } : {}),
      }),
    );
  }

  /** Whether the object exists (HeadObject); other errors propagate. */
  async objectExists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return true;
    } catch (err) {
      const e = err as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (
        e.name === 'NotFound' ||
        e.name === 'NoSuchKey' ||
        e.$metadata?.httpStatusCode === 404
      )
        return false;
      throw err;
    }
  }

  /** Size in bytes of the object (HeadObject). */
  async getObjectSize(key: string): Promise<number> {
    const head = await this.client.send(
      new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return head.ContentLength ?? 0;
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  /** Deletes the object and, for images, its generated thumbnails (best-effort). */
  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if (IMAGE_KEY_RE.test(key)) {
      await Promise.all(
        THUMB_WIDTHS.map((w) =>
          this.client
            .send(
              new DeleteObjectCommand({
                Bucket: this.bucket,
                Key: thumbKey(key, w),
              }),
            )
            .catch(() => undefined),
        ),
      );
    }
  }
}
