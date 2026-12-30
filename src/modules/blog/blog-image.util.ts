import { randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Sharp's callable CommonJS export needs import assignment with esModuleInterop:false.
import sharp = require('sharp');

export const BLOG_IMAGE_DIR = './uploads/blog';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

/**
 * Stores an image as a local journal upload (same folder and `<uuid>.<ext>` naming as POST /blog/images)
 * and returns its `/uploads/blog/...` URL. Formats the journal does not accept (e.g. HEIC) become JPEG.
 */
export async function saveBlogImage(
  data: Buffer,
  mimeType: string,
): Promise<string> {
  let ext = EXTENSIONS[mimeType.toLowerCase()];
  let body = data;
  if (!ext) {
    body = await sharp(data).rotate().jpeg({ quality: 85 }).toBuffer();
    ext = '.jpg';
  }
  const filename = `${randomUUID()}${ext}`;
  await mkdir(BLOG_IMAGE_DIR, { recursive: true });
  await writeFile(join(BLOG_IMAGE_DIR, filename), body);
  return `/uploads/blog/${filename}`;
}
