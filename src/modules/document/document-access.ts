import { getRequestSessionContext } from '../../common/context/request-context';

/** Documents without a car are personal: they don't exist in a business session. */
export function isBusinessSession(): boolean {
  return getRequestSessionContext()?.type === 'business';
}

/** Who may see a document that has no car: only its owner, only in the personal context. */
export function canAccessCarlessDocument(
  document: { user_id: number | null },
  userId: number,
): boolean {
  return document.user_id === userId && !isBusinessSession();
}
