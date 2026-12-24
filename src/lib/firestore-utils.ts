import { auth } from './firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function toSafeDate(ts: any): Date {
  if (!ts) return new Date(0);
  if (typeof ts.toDate === 'function') {
    try {
      const d = ts.toDate();
      if (d instanceof Date && !isNaN(d.getTime())) return d;
    } catch {
      // fall through
    }
  }
  if (ts instanceof Date) return isNaN(ts.getTime()) ? new Date(0) : ts;
  if (typeof ts === 'object' && typeof ts.seconds === 'number') {
    const nanos = typeof ts.nanoseconds === 'number' ? ts.nanoseconds : 0;
    return new Date(ts.seconds * 1000 + Math.floor(nanos / 1e6));
  }
  if (typeof ts === 'object' && ts.__jsDate === true && typeof ts.ms === 'number') {
    return new Date(ts.ms);
  }
  if (typeof ts === 'string' || typeof ts === 'number') {
    const d = new Date(ts);
    if (!isNaN(d.getTime())) return d;
  }
  return new Date(0);
}

