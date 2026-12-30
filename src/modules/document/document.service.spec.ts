import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import * as requestContext from '../../common/context/request-context';
import { DocumentService } from './document.service';
import { MAX_OTHER_DOCUMENTS } from './other-document-limit';

describe('DocumentService: OTHER documents', () => {
  const create = jest.fn();
  const update = jest.fn();
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn();
  const lock = jest.fn();
  const ownedCar = jest.fn();
  const hasAccess = jest.fn();
  let existing: Record<string, unknown>;
  let service: DocumentService;

  beforeEach(() => {
    jest.clearAllMocks();
    existing = { id: 1, car_id: 1, document_type: 'OTHER', title: 'Permit' };
    const echo = ({ data }: { data: object }) =>
      Promise.resolve({ ...existing, file_url: null, ...data });
    create.mockImplementation(echo);
    update.mockImplementation(echo);
    count.mockResolvedValue(0);
    ownedCar.mockResolvedValue({ id: 1 });
    hasAccess.mockResolvedValue(undefined);
    const prisma = {
      document: {
        create,
        update,
        count,
        findMany,
        findUnique: async () => existing,
        delete: async () => existing,
      },
      car: { findFirst: ownedCar },
      documentReminderSent: {
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      reminderSnooze: { updateMany: jest.fn(), deleteMany: jest.fn() },
      $executeRaw: lock,
      $transaction: (run: (tx: unknown) => unknown) => run(prisma),
    };
    service = new DocumentService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        assertHasAccess: hasAccess,
        getAccessibleCarIds: async () => [1],
      } as never,
      { resolveLinkedSupplierId: async () => undefined } as never,
      { get: () => undefined } as never,
    );
  });

  it('refuses to create one without a title', async () => {
    await expect(
      service.createDocument(
        { document_type: 'OTHER', car_id: 1, title: '   ' },
        1,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('trims the title and keeps the notes', async () => {
    const dto = await service.createDocument(
      { document_type: 'OTHER', car_id: 1, title: '  Fine ', notes: 'paid' },
      1,
    );
    expect(dto).toMatchObject({ title: 'Fine', notes: 'paid' });
  });

  it('stores no title or notes for other types', async () => {
    const dto = await service.createDocument(
      { document_type: 'RCA', car_id: 1, title: 'x', notes: 'y' },
      1,
    );
    expect(dto).toMatchObject({ title: null, notes: null });
  });

  it('refuses an update that empties the title', async () => {
    await expect(
      service.updateDocument(1, { title: '' }, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses turning an untitled document into OTHER', async () => {
    existing = { id: 1, car_id: 1, document_type: 'RCA', title: null };
    await expect(
      service.updateDocument(1, { document_type: 'OTHER' }, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses turning a document with a large file into OTHER', async () => {
    existing = {
      id: 1,
      car_id: 1,
      document_type: 'RCA',
      file_size: 6 * 1024 * 1024,
    };
    await expect(
      service.updateDocument(1, { document_type: 'OTHER', title: 'x' }, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps the title on an update that does not send it', async () => {
    const dto = await service.updateDocument(1, { notes: 'n' }, 1);
    expect(dto).toMatchObject({ title: 'Permit', notes: 'n' });
  });

  const carless = {
    id: 1,
    car_id: null,
    user_id: 1,
    document_type: 'OTHER',
    title: 'Permit',
  };
  const inBusiness = () =>
    jest
      .spyOn(requestContext, 'getRequestSessionContext')
      .mockReturnValue({ type: 'business', orgId: 3 } as never);

  afterEach(() => jest.restoreAllMocks());

  it('creates an OTHER document without a car for the acting user', async () => {
    const dto = await service.createDocument(
      { document_type: 'OTHER', title: 'x' },
      1,
    );
    expect(dto.car_id).toBeNull();
    expect(create.mock.calls[0][0].data).toMatchObject({ user_id: 1 });
    expect(hasAccess).not.toHaveBeenCalled();
  });

  it('refuses another type without a car', async () => {
    await expect(
      service.createDocument({ document_type: 'RCA' }, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
    existing = { ...carless };
    await expect(
      service.updateDocument(1, { document_type: 'RCA' }, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each([null, 1])(
    'stops at the limit (car %s), counting under a lock',
    async (carId) => {
      count.mockResolvedValue(MAX_OTHER_DOCUMENTS);
      await expect(
        service.createDocument(
          { document_type: 'OTHER', title: 'x', car_id: carId },
          1,
        ),
      ).rejects.toMatchObject({
        response: { code: 'OTHER_DOCUMENT_LIMIT' },
      });
      expect(lock).toHaveBeenCalled();
      expect(count.mock.calls[0][0].where).toMatchObject(
        carId == null ? { car_id: null, user_id: 1 } : { car_id: carId },
      );
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('does not limit other types', async () => {
    count.mockResolvedValue(MAX_OTHER_DOCUMENTS);
    await service.createDocument({ document_type: 'RCA', car_id: 1 }, 1);
    expect(count).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalled();
  });

  it('hides a car-less document from anyone but its owner', async () => {
    existing = { ...carless };
    await expect(service.getDocument(1, 2)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.updateDocument(1, { notes: 'n' }, 2),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deleteDocument(1, 2)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.getFileLink(1, 2, false)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('hides it from its owner in a business session', async () => {
    existing = { ...carless };
    inBusiness();
    await expect(service.getDocument(1, 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.createDocument({ document_type: 'OTHER', title: 'x' }, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
    await service.getAllDocumentsByUser(1);
    expect(findMany.mock.calls[0][0].where).toEqual({ car_id: { in: [1] } });
  });

  it('lists the car-less ones of this user in a personal session', async () => {
    await service.getAllDocumentsByUser(1);
    expect(findMany.mock.calls[0][0].where.OR).toContainEqual({
      car_id: null,
      user_id: 1,
    });
  });

  it('lets only the car owner take a document off the car', async () => {
    ownedCar.mockResolvedValue(null);
    await expect(
      service.updateDocument(1, { car_id: null }, 2),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(update).not.toHaveBeenCalled();
  });

  it('moves a document off a car and back', async () => {
    await service.updateDocument(1, { car_id: null }, 1);
    expect(update.mock.calls[0][0].data).toMatchObject({
      car_id: null,
      user_id: 1,
    });
    existing = { ...carless };
    await service.updateDocument(1, { car_id: 2 }, 1);
    expect(hasAccess).toHaveBeenLastCalledWith(2, 1);
    expect(update.mock.calls[1][0].data).toMatchObject({
      car_id: 2,
      user_id: null,
    });
  });
});
