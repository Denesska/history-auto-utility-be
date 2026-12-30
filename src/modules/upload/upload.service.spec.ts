import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CarAccessService } from '../car-access/car-access.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { ContextType } from './dto/request-upload.dto';
import { UploadService } from './upload.service';

describe('UploadService — access to the upload target', () => {
  const ME = 1;
  const MY_CAR = 10;
  const OTHER_CAR = 20;

  const create = jest.fn();
  const updateRecord = jest.fn();
  const updateDocument = jest.fn();
  const findRecord = jest.fn();
  const createPresignedPutUrl = jest.fn();
  // Record id 1 sits on my car, id 2 on someone else's, anything else does not exist.
  const onCar = async ({ where }: { where: { id: number } }) =>
    where.id === 1
      ? { car_id: MY_CAR }
      : where.id === 2
        ? { car_id: OTHER_CAR }
        : null;
  let service: UploadService;

  beforeEach(() => {
    jest.clearAllMocks();
    createPresignedPutUrl.mockResolvedValue('https://r2.example.test/put');
    create.mockResolvedValue({ id: 5 });
    updateRecord.mockResolvedValue({
      id: 5,
      file_key: 'k',
      uploaded_at: new Date(),
    });
    const prisma = {
      uploadedFile: { create, update: updateRecord, findUnique: findRecord },
      document: { findUnique: onCar, update: updateDocument },
      maintenanceRecord: { findUnique: onCar },
      // Memory 1 is mine, memory 2 someone else's; both are in a trip on my car.
      tripMoment: {
        findUnique: async ({ where, select }: any) =>
          select.trip
            ? { trip: { id: 3, car_id: MY_CAR } }
            : { user_id: where.id === 1 ? ME : ME + 1 },
      },
      blogEntry: {
        findFirst: async ({ where }: any) =>
          where.id === 1 && where.user_id === ME ? { id: 1 } : null,
      },
    } as unknown as PrismaService;
    const carAccess = {
      assertHasAccess: jest.fn(async (carId: number) => {
        if (carId !== MY_CAR) throw new ForbiddenException();
      }),
    } as unknown as CarAccessService;
    const config = { get: () => undefined } as unknown as ConfigService;
    service = new UploadService(
      prisma,
      { createPresignedPutUrl } as unknown as StorageService,
      carAccess,
      { prewarm: jest.fn() } as never,
      { mirrorConfirmed: jest.fn() } as never,
      config,
    );
  });

  const request = (contextType: ContextType, contextId?: number) =>
    service.requestUpload(ME, {
      originalFileName: 'a.pdf',
      mimeType: 'application/pdf',
      size: 10,
      contextType,
      contextId,
    });

  it.each<[ContextType, number]>([
    ['document', 1],
    ['maintenance', 1],
    ['maintenance_invoice', 1],
    ['car', MY_CAR],
    ['journal', 1],
  ])('allows %s %d, which the user can access', async (type, id) => {
    await expect(request(type, id)).resolves.toMatchObject({ fileId: 5 });
  });

  it.each<[ContextType, number]>([
    ['document', 2],
    ['document', 99],
    ['maintenance', 2],
    ['maintenance_invoice', 2],
    ['car', OTHER_CAR],
    ['journal', 2],
    ['inspection', 1],
  ])('refuses %s %d without creating anything', async (type, id) => {
    await expect(request(type, id)).rejects.toThrow(NotFoundException);
    expect(createPresignedPutUrl).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('lets only its author add photos to a memory', async () => {
    await expect(request('trip_moment', 1)).resolves.toMatchObject({
      fileId: 5,
    });
    create.mockClear();
    await expect(request('trip_moment', 2)).rejects.toThrow(ForbiddenException);
    expect(create).not.toHaveBeenCalled();
  });

  it('allows an upload that is not linked to a record', async () => {
    await expect(request('journal')).resolves.toMatchObject({ fileId: 5 });
  });

  const pending = (contextId: number) => ({
    id: 5,
    user_id: ME,
    status: 'PENDING',
    context_type: 'document',
    context_id: contextId,
    file_key: 'k',
    original_file_name: 'a.pdf',
    size: 10,
  });

  it("does not replace the file of someone else's document on confirm", async () => {
    findRecord.mockResolvedValue(pending(2));

    await expect(service.confirmUpload(ME, 5)).rejects.toThrow(
      NotFoundException,
    );
    expect(updateRecord).not.toHaveBeenCalled();
    expect(updateDocument).not.toHaveBeenCalled();
  });

  it('links the file on confirm when the user has access', async () => {
    findRecord.mockResolvedValue(pending(1));

    await service.confirmUpload(ME, 5);

    expect(updateDocument.mock.calls[0][0].where).toEqual({ id: 1 });
  });
});
