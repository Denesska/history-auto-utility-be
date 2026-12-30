import { Injectable, Logger } from '@nestjs/common';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';

/** `/uploads/<folder>/<file>` — only the folders multer writes to, and never a nested path. */
const UPLOAD_PATH = /\/uploads\/(cars|blog|documents)\/([^/\\?#"'\s<>()]+)/g;

/** True for a value that points at a file on this server's disk rather than at an R2 object key. */
export function isLocalUpload(value: string): boolean {
  return /^(https?:\/\/[^/]+)?\/uploads\//.test(value);
}

/**
 * Removes files from the local `uploads/` folder once the rows pointing at them are gone.
 */
@Injectable()
export class LocalUploadService {
  private readonly logger = new Logger(LocalUploadService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Call AFTER the database change. `sources` may be file URLs or any text/JSON containing them.
   * A file is removed only if no row references it any more: URLs are supplied by clients, so a
   * deleted row proves nothing about who else uses the file. Never throws.
   */
  async removeUnreferenced(sources: unknown[]): Promise<void> {
    const paths = new Set<string>();
    for (const source of sources) {
      if (source == null) continue;
      const text = typeof source === 'string' ? source : JSON.stringify(source);
      for (const [path, , fileName] of text.matchAll(UPLOAD_PATH)) {
        if (fileName !== '.' && fileName !== '..') paths.add(path);
      }
    }

    for (const path of paths) {
      try {
        if (await this.isReferenced(path)) continue;
        await unlink(join(process.cwd(), path));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        this.logger.error(
          `Could not remove an uploaded file: ${(err as Error).message}`,
        );
      }
    }
  }

  private async isReferenced(path: string): Promise<boolean> {
    const counts = await Promise.all([
      this.prisma.carPhoto.count({ where: { url: { contains: path } } }),
      this.prisma.document.count({ where: { file_url: { contains: path } } }),
      this.prisma.blogImage.count({ where: { url: { contains: path } } }),
      this.prisma.blogEntry.count({
        where: { cover_image_url: { contains: path } },
      }),
    ]);
    if (counts.some((count) => count > 0)) return true;

    const [{ used }] = await this.prisma.$queryRaw<{ used: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "BlogEntry"
        WHERE position(${path} in coalesce(content_json::text, '') || content) > 0
      ) AS used`;
    return used;
  }
}
