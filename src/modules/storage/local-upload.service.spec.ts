import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { isLocalUpload, LocalUploadService } from './local-upload.service';

describe('LocalUploadService', () => {
  let root: string;
  let referenced: string[];
  let usedInEntryText: string[];
  let service: LocalUploadService;

  const file = (relative: string) => join(root, relative);
  const create = (relative: string) => writeFileSync(file(relative), 'x');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'uploads-spec-'));
    for (const folder of [
      'uploads/cars',
      'uploads/blog',
      'uploads/documents',
    ]) {
      mkdirSync(file(folder), { recursive: true });
    }
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    referenced = [];
    usedInEntryText = [];

    const count = jest.fn(async ({ where }) => {
      const [condition] = Object.values(where) as { contains: string }[];
      return referenced.filter((url) => url.includes(condition.contains))
        .length;
    });
    const prisma = {
      carPhoto: { count },
      document: { count },
      blogImage: { count },
      blogEntry: { count },
      $queryRaw: jest.fn(async (_sql: unknown, path: string) => [
        { used: usedInEntryText.includes(path) },
      ]),
    } as unknown as PrismaService;
    service = new LocalUploadService(prisma);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('removes an unreferenced file, given a relative or an absolute URL', async () => {
    create('uploads/cars/a.jpg');
    create('uploads/documents/b.pdf');

    await service.removeUnreferenced([
      '/uploads/cars/a.jpg',
      'https://api.example.test/uploads/documents/b.pdf?x=1',
    ]);

    expect(existsSync(file('uploads/cars/a.jpg'))).toBe(false);
    expect(existsSync(file('uploads/documents/b.pdf'))).toBe(false);
  });

  it('keeps a file another row still points to', async () => {
    create('uploads/cars/a.jpg');
    referenced = ['https://api.example.test/uploads/cars/a.jpg'];

    await service.removeUnreferenced(['/uploads/cars/a.jpg']);

    expect(existsSync(file('uploads/cars/a.jpg'))).toBe(true);
  });

  it('keeps a file used inside a journal entry', async () => {
    create('uploads/blog/a.jpg');
    usedInEntryText = ['/uploads/blog/a.jpg'];

    await service.removeUnreferenced(['/uploads/blog/a.jpg']);

    expect(existsSync(file('uploads/blog/a.jpg'))).toBe(true);
  });

  it('finds the files embedded in editor JSON', async () => {
    create('uploads/blog/a.jpg');
    create('uploads/blog/b.png');

    await service.removeUnreferenced([
      {
        blocks: [
          { src: '/uploads/blog/a.jpg' },
          { html: '<img src="/uploads/blog/b.png">' },
        ],
      },
      null,
      undefined,
    ]);

    expect(existsSync(file('uploads/blog/a.jpg'))).toBe(false);
    expect(existsSync(file('uploads/blog/b.png'))).toBe(false);
  });

  it('never leaves the upload folders', async () => {
    create('secret.txt');
    create('uploads/secret.txt');

    await service.removeUnreferenced([
      '/uploads/cars/../../secret.txt',
      '/uploads/cars/..',
      '/uploads/secret.txt',
      '/uploads/other/secret.txt',
      '../secret.txt',
      'users/1/document/2/scan.pdf',
    ]);

    expect(existsSync(file('secret.txt'))).toBe(true);
    expect(existsSync(file('uploads/secret.txt'))).toBe(true);
  });

  it('ignores a file that is already gone', async () => {
    await expect(
      service.removeUnreferenced(['/uploads/cars/missing.jpg']),
    ).resolves.toBeUndefined();
  });

  it('keeps the file and does not throw when the reference check fails', async () => {
    create('uploads/cars/a.jpg');
    jest
      .spyOn(service['prisma'].carPhoto, 'count')
      .mockRejectedValue(new Error('db down'));
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    await expect(
      service.removeUnreferenced(['/uploads/cars/a.jpg']),
    ).resolves.toBeUndefined();
    expect(existsSync(file('uploads/cars/a.jpg'))).toBe(true);
  });

  it('tells local uploads apart from storage keys', () => {
    expect(isLocalUpload('/uploads/cars/a.jpg')).toBe(true);
    expect(isLocalUpload('https://api.example.test/uploads/blog/a.jpg')).toBe(
      true,
    );
    expect(isLocalUpload('users/1/document/2/uploads/scan.pdf')).toBe(false);
  });
});
