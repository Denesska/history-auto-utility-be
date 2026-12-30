import { PrismaService } from '../../prisma/prisma.service';
import { AttachmentCleanupService } from './attachment-cleanup.service';
import { StorageService } from './storage.service';

describe('AttachmentCleanupService', () => {
  const findMany = jest.fn();
  const update = jest.fn();
  const count = jest.fn();
  const countRows = jest.fn();
  const deleteObject = jest.fn();
  let service: AttachmentCleanupService;

  const files = [
    { id: 1, file_key: 'k1' },
    { id: 2, file_key: 'k2' },
  ];
  // The whole uploaded_files table; `update` writes to it, so later counts see earlier removals.
  let rows: { id: number; file_key: string; status: string }[];
  const row = (id: number, file_key: string) => ({
    id,
    file_key,
    status: 'UPLOADED',
  });
  const markedDeleted = () =>
    update.mock.calls.map(([query]) => query.where.id);

  beforeEach(() => {
    jest.resetAllMocks();
    findMany.mockResolvedValue(files);
    count.mockResolvedValue(0);
    rows = files.map((f) => row(f.id, f.file_key));
    countRows.mockImplementation(
      async ({ where }) =>
        rows.filter(
          (r) =>
            r.file_key === where.file_key &&
            r.id !== where.id.not &&
            r.status !== where.status.not,
        ).length,
    );
    update.mockImplementation(async ({ where, data }) =>
      Object.assign(
        rows.find((r) => r.id === where.id)!,
        data,
      ),
    );
    const prisma = {
      uploadedFile: { findMany, update, count: countRows },
      document: { count },
    } as unknown as PrismaService;
    service = new AttachmentCleanupService(prisma, {
      deleteObject,
    } as unknown as StorageService);
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
  });

  it('removes the objects of the given records and marks their rows deleted', async () => {
    await service.removeFor(['maintenance', 'maintenance_invoice'], [7]);

    expect(findMany.mock.calls[0][0].where).toEqual({
      context_type: { in: ['maintenance', 'maintenance_invoice'] },
      context_id: { in: [7] },
      status: { not: 'DELETED' },
    });
    expect(deleteObject.mock.calls).toEqual([['k1'], ['k2']]);
    expect(markedDeleted()).toEqual([1, 2]);
  });

  it('does not query anything without record ids', async () => {
    await service.removeFor(['document'], []);

    expect(findMany).not.toHaveBeenCalled();
  });

  it('keeps an object a document still points to', async () => {
    count.mockImplementation(async ({ where }) =>
      where.file_url === 'k1' ? 1 : 0,
    );

    await service.removeFor(['document'], [7]);

    expect(deleteObject.mock.calls).toEqual([['k2']]);
    expect(markedDeleted()).toEqual([2]);
  });

  it('keeps an object another live row shares, and still marks its own row deleted', async () => {
    rows = [row(1, 'k1'), row(3, 'k1')];
    findMany.mockResolvedValue([files[0]]);

    await service.removeFor(['maintenance'], [7]);

    expect(deleteObject).not.toHaveBeenCalled();
    expect(markedDeleted()).toEqual([1]);
  });

  it('removes a shared object once, when its last row goes in the same call', async () => {
    const shared = [row(1, 'k1'), row(3, 'k1')];
    rows = shared;
    findMany.mockResolvedValue([...shared]);

    await service.removeFor(['maintenance', 'trip_expense'], [7]);

    expect(deleteObject.mock.calls).toEqual([['k1']]);
    expect(markedDeleted()).toEqual([1, 3]);
  });

  it('leaves the row un-deleted when storage fails, and carries on with the others', async () => {
    deleteObject.mockImplementation(async (key: string) => {
      if (key === 'k1') throw new Error('r2 down');
    });

    await expect(service.removeFor(['document'], [7])).resolves.toBeUndefined();

    expect(markedDeleted()).toEqual([2]);
  });

  it('does not throw when the lookup fails', async () => {
    findMany.mockRejectedValue(new Error('db down'));

    await expect(service.removeFor(['document'], [7])).resolves.toBeUndefined();
    expect(deleteObject).not.toHaveBeenCalled();
  });
});
