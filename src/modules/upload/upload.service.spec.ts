import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as requestContext from '../../common/context/request-context';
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
      // Documents 3 and 4 have no car: 3 is mine, 4 someone else's.
      document: {
        findUnique: async (q: { where: { id: number } }) =>
          q.where.id === 3
            ? { car_id: null, user_id: ME }
            : q.where.id === 4
              ? { car_id: null, user_id: ME + 1 }
              : onCar(q),
        update: updateDocument,
      },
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
      {
        createPresignedPutUrl,
        objectExists: async () => true,
        getObjectSize: async () => 10,
      } as unknown as StorageService,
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

  it('allows the owner of a document without a car, and nobody else', async () => {
    await expect(request('document', 3)).resolves.toMatchObject({ fileId: 5 });
    await expect(request('document', 4)).rejects.toThrow(NotFoundException);
  });

  it('refuses a document without a car in a business session', async () => {
    jest
      .spyOn(requestContext, 'getRequestSessionContext')
      .mockReturnValue({ type: 'business', orgId: 3 } as never);
    await expect(request('document', 3)).rejects.toThrow(NotFoundException);
    expect(create).not.toHaveBeenCalled();
    jest.restoreAllMocks();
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
    mime_type: 'application/pdf',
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

describe('UploadService — document file rules', () => {
  const DOCX =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const MB = 1024 * 1024;
  let type: string;
  let record: Record<string, unknown>;
  const storage = {
    createPresignedPutUrl: jest.fn(),
    createPresignedGetUrl: jest.fn(),
    objectExists: jest.fn(),
    getObjectSize: jest.fn(),
    deleteObject: jest.fn(),
  };
  const updateRecord = jest.fn();
  const updateDocument = jest.fn();
  let service: UploadService;

  beforeEach(() => {
    jest.clearAllMocks();
    type = 'OTHER';
    record = {
      id: 5,
      user_id: 1,
      context_type: 'document',
      context_id: 1,
      file_key: 'k',
      original_file_name: 'calc.docx',
      mime_type: DOCX,
      size: 10,
      status: 'PENDING',
    };
    storage.objectExists.mockResolvedValue(true);
    storage.getObjectSize.mockResolvedValue(2 * MB);
    updateRecord.mockResolvedValue({ ...record, uploaded_at: new Date() });
    service = new UploadService(
      {
        uploadedFile: {
          create: jest.fn().mockResolvedValue({ id: 5 }),
          update: updateRecord,
          findUnique: async () => record,
        },
        document: {
          findUnique: async () => ({ car_id: 1, document_type: type }),
          update: updateDocument,
        },
      } as never,
      storage as never,
      { assertHasAccess: jest.fn() } as never,
      { prewarm: jest.fn() } as never,
      { mirrorConfirmed: jest.fn() } as never,
      { get: () => undefined } as never,
    );
  });

  const request = (originalFileName: string, mimeType: string, size = 10) =>
    service.requestUpload(1, {
      originalFileName,
      mimeType,
      size,
      contextType: 'document',
      contextId: 1,
    });

  it('accepts a docx on an OTHER document', async () => {
    await expect(request('calc.docx', DOCX)).resolves.toMatchObject({
      fileId: 5,
    });
  });

  it('rejects a docx on another document type', async () => {
    type = 'RCA';
    await expect(request('calc.docx', DOCX)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([
    ['big.pdf', 'application/pdf', 5 * MB + 1],
    ['page.html', 'text/html', 10],
    ['macro.docm', DOCX, 10],
  ])('rejects %s on an OTHER document', async (name, mime, size) => {
    await expect(request(name, mime, size)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.createPresignedPutUrl).not.toHaveBeenCalled();
  });

  it('keeps the old PDF limit for other document types', async () => {
    type = 'RCA';
    await expect(
      request('big.pdf', 'application/pdf', 15 * MB),
    ).resolves.toMatchObject({ fileId: 5 });
  });

  it('stores the real size at confirm', async () => {
    await service.confirmUpload(1, 5);
    expect(updateDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ file_size: 2 * MB }),
      }),
    );
  });

  it('deletes the object and refuses a file that turned out too large', async () => {
    storage.getObjectSize.mockResolvedValue(6 * MB);
    await expect(service.confirmUpload(1, 5)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.deleteObject).toHaveBeenCalledWith('k');
    expect(updateRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'DELETED' }),
      }),
    );
    expect(updateDocument).not.toHaveBeenCalled();
  });

  it('refuses to confirm when nothing was uploaded', async () => {
    storage.objectExists.mockResolvedValue(false);
    await expect(service.confirmUpload(1, 5)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(updateDocument).not.toHaveBeenCalled();
  });

  it('serves an Office file as attachment even without download', async () => {
    await service.getReadUrl(1, 5);
    expect(storage.createPresignedGetUrl).toHaveBeenCalledWith(
      'k',
      expect.any(Number),
      'calc.docx',
    );
  });
});
