import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OTHER_DOCUMENT_TYPE } from '../upload/document-upload.rules';

/** OTHER documents one car, or one person without a car, may hold. */
export const MAX_OTHER_DOCUMENTS = 20;

/** Advisory lock namespaces, one per kind of bucket. */
const CAR_LOCK = 4711;
const USER_LOCK = 4712;

/**
 * Must run inside the transaction that writes the document: the lock is held until it ends, so
 * parallel requests for the same car (or person) are counted one after the other.
 */
export async function assertOtherDocumentLimit(
  tx: Prisma.TransactionClient,
  bucket: { carId: number | null; userId: number },
  excludeId?: number,
): Promise<void> {
  const [namespace, key] =
    bucket.carId != null
      ? [CAR_LOCK, bucket.carId]
      : [USER_LOCK, bucket.userId];
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${namespace}::int, ${key}::int)`;
  const count = await tx.document.count({
    where: {
      document_type: OTHER_DOCUMENT_TYPE,
      ...(bucket.carId != null
        ? { car_id: bucket.carId }
        : { car_id: null, user_id: bucket.userId }),
      ...(excludeId != null && { id: { not: excludeId } }),
    },
  });
  if (count >= MAX_OTHER_DOCUMENTS) {
    throw new BadRequestException({
      code: 'OTHER_DOCUMENT_LIMIT',
      message: `At most ${MAX_OTHER_DOCUMENTS} other documents are allowed here`,
    });
  }
}
