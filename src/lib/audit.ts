import { doc, setDoc, Timestamp } from 'firebase/firestore';
import { db } from './firebase';
import { UserProfile } from '@/types';
import {
  SyncOperationStep,
  enqueueTransaction,
  generateFirestoreDocId,
  isQuotaError,
  isQuotaOrNetworkError,
} from './syncQueue';

const buildAuditPayload = (
  user: UserProfile | null,
  action: string,
  details: string,
  entityId?: string,
  entityType?: string
) => {
  const activeUser = user || {
    id: 'system',
    name: 'Staff / POS System',
    email: 'pos@system.local',
  };

  return {
    activeUser,
    data: {
      userId: activeUser.id,
      userName: activeUser.name || activeUser.email || 'Staff / POS System',
      userEmail: activeUser.email || '',
      action,
      details,
      entityId: entityId || null,
      entityType: entityType || null,
      timestamp: Timestamp.now(),
    },
  };
};

export const buildAuditLogStep = (
  user: UserProfile | null,
  action: string,
  details: string,
  entityId?: string,
  entityType?: string
): { id: string; step: SyncOperationStep } => {
  const id = generateFirestoreDocId('audit_logs');
  const { data } = buildAuditPayload(user, action, details, entityId, entityType);
  return {
    id,
    step: {
      kind: 'set',
      collection: 'audit_logs',
      docId: id,
      data,
    },
  };
};

export const logAction = async (
  user: UserProfile | null,
  action: string,
  details: string,
  entityId?: string,
  entityType?: string
) => {
  const id = generateFirestoreDocId('audit_logs');
  const { activeUser, data } = buildAuditPayload(user, action, details, entityId, entityType);

  try {
    await setDoc(doc(db, 'audit_logs', id), data);
  } catch (error: any) {
    console.error('Failed to log action:', error);
    if (isQuotaOrNetworkError(error)) {
      try {
        await enqueueTransaction({
          id: `audit_${id}`,
          txType: 'audit_log',
          mode: 'batch',
          title: `${action.replace(/_/g, ' ')} • ${data.userName}`,
          summary: details,
          locationId: (activeUser as UserProfile).locationId || null,
          locationName: null,
          createdBy: activeUser.id,
          createdByName: data.userName,
          steps: [
            {
              kind: 'set',
              collection: 'audit_logs',
              docId: id,
              data,
            },
          ],
          lastError: isQuotaError(error)
            ? 'Write limit reached. Saved locally for manual upload.'
            : 'Saved while offline. Upload manually when reconnected.',
        });
      } catch (queueErr) {
        console.warn('Failed to queue audit log locally:', queueErr);
      }
    }
  }
};
